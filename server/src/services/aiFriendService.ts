import { getSupabase } from '../config/database.js';
import { env } from '../config/env.js';
import { Forbidden, AppError } from '../middleware/errorHandler.js';
import { getAiFriendSubscriptionStatus } from './aiFriendSubscriptionService.js';
import { isAiFriendUserFullyVerified } from './aiFriendEntitlement.js';
import { getUserVerificationStatus } from './verificationService.js';

export interface AiFriendMessage { role: 'user' | 'model'; text: string; }
export type AiFriendPersonality = 'friend' | 'listener' | 'motivator' | 'funny' | 'mentor';

const MAX_HISTORY_MESSAGES = 8;
const MAX_HISTORY_MESSAGE_CHARS = 1200;
const MAX_OUTPUT_TOKENS = 450;
const GEMINI_TIMEOUT_MS = 20000;

export async function getAiFriendVerification(userId: string) {
  const supabase = getSupabase();
  const { data: user, error } = await supabase.from('users')
    .select('is_active, ai_friend_adult_confirmed_at')
    .eq('id', userId).single();
  if (error || !user) throw new AppError('Unable to verify account status.', 503, 'VERIFICATION_UNAVAILABLE');
  if (!user.is_active) throw Forbidden('Your account is inactive.');

  // AI Friend follows the account's full YorBuddy verification gate:
  // verified email + verified mobile OTP + approved KYC.
  const verification = await getUserVerificationStatus(supabase, userId);
  const fullyVerified = isAiFriendUserFullyVerified(verification.email, verification.phone, verification.kyc);

  return {
    email: verification.email,
    phone: verification.phone,
    kyc: verification.kyc,
    adult_confirmed: !!user.ai_friend_adult_confirmed_at,
    is_fully_verified: fullyVerified,
  };
}

export async function confirmAiFriendAdultStatus(userId: string) {
  const supabase = getSupabase();
  const { data: user, error } = await supabase.from('users').select('is_active').eq('id', userId).single();
  if (error || !user) throw new AppError('Unable to verify account status.', 503, 'VERIFICATION_UNAVAILABLE');
  if (!user.is_active) throw Forbidden('Your account is inactive.');
  const { error: updateError } = await supabase.from('users')
    .update({ ai_friend_adult_confirmed_at: new Date().toISOString() }).eq('id', userId);
  if (updateError) throw new AppError('Unable to save your age confirmation.', 503, 'AGE_CONFIRMATION_FAILED');
  return { adult_confirmed: true };
}

export async function sendAiFriendMessage(userId: string, history: AiFriendMessage[], message: string, personality: AiFriendPersonality = 'friend'): Promise<string> {
  const verification = await getAiFriendVerification(userId);
  if (!verification.is_fully_verified) throw Forbidden('Verify your email, mobile number, and complete KYC approval to use AI Friend.');
  if (!verification.adult_confirmed) throw Forbidden('Please confirm that you are 18 or older to use AI Friend.');
  const entitlement = await getAiFriendSubscriptionStatus(userId);
  if (!entitlement.can_chat) throw Forbidden('Your AI Friend access is inactive or expired. Start your free trial or choose a paid plan.');
  if (!env.GEMINI_API_KEY) throw new AppError('AI Friend is not configured yet. Please contact support.', 503, 'AI_FRIEND_NOT_CONFIGURED');

  const safeHistory = history.slice(-MAX_HISTORY_MESSAGES).map((item) => ({
    role: item.role,
    parts: [{ text: item.text.slice(0, MAX_HISTORY_MESSAGE_CHARS) }],
  }));
  const contents = [
    ...safeHistory,
    { role: 'user', parts: [{ text: message.slice(0, 1500) }] },
  ];
  const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(env.GEMINI_MODEL) + ':generateContent';
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': env.GEMINI_API_KEY,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: `You are YorBuddy AI Friend, a warm, respectful, supportive AI companion for adults in India. You are strictly platonic: never act as a dating, romantic, sexual, escort, or meet-up service. Be transparent that you are AI, not a human. Do not claim to be a therapist, doctor, or emergency service. Never request passwords, OTPs, Aadhaar numbers, PAN numbers, or identity document images. Reply naturally in Hindi, English, or Hinglish, matching the user's language. Selected style: ${personality}. friend: warm and conversational; listener: patient and empathetic; motivator: encouraging and practical; funny: gently playful; mentor: thoughtful and actionable. Preserve safety and platonic boundaries in every style.` }] },
        contents,
        generationConfig: { temperature: 0.7, maxOutputTokens: MAX_OUTPUT_TOKENS },
      }),
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    console.error('[AI_FRIEND] Gemini network failure:', timedOut ? 'timeout' : 'request failed');
    throw new AppError(
      timedOut ? 'AI Friend is taking too long to respond. Please try again.' : 'AI Friend is temporarily unavailable. Please try again shortly.',
      503,
      timedOut ? 'AI_FRIEND_TIMEOUT' : 'AI_FRIEND_UNAVAILABLE'
    );
  }

  let payload: any = {};
  try {
    payload = await response.json();
  } catch {
    console.error('[AI_FRIEND] Gemini returned a non-JSON response:', response.status);
  }
  if (!response.ok) {
    const upstreamStatus = payload?.error?.status;
    if (response.status === 429 || upstreamStatus === 'RESOURCE_EXHAUSTED') {
      throw new AppError('AI Friend has reached its free usage limit for now. Please wait and try again later.', 429, 'AI_FRIEND_QUOTA_EXCEEDED');
    }
    console.error('[AI_FRIEND] Gemini request failed:', response.status, upstreamStatus || 'upstream error');
    throw new AppError('AI Friend could not respond right now. Please try again shortly.', 502, 'AI_FRIEND_UPSTREAM_ERROR');
  }
  const reply = payload?.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || '').join('').trim();
  if (!reply) throw new AppError('AI Friend returned an empty response. Please try again.', 502, 'AI_FRIEND_EMPTY_RESPONSE');
  return reply;
}


export const AI_FRIEND_PERSONALITIES: AiFriendPersonality[] = ['friend', 'listener', 'motivator', 'funny', 'mentor'];

export async function getAiFriendChatHistory(
  userId: string,
  personality: AiFriendPersonality,
  limit = 100,
): Promise<Array<{ id: string; role: 'user' | 'model'; text: string; created_at: string }>> {
  const supabase = getSupabase();
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);
  const { data, error } = await supabase
    .from('ai_friend_messages')
    .select('id, role, content, created_at')
    .eq('user_id', userId)
    .eq('personality', personality)
    .order('created_at', { ascending: false })
    .limit(safeLimit);
  if (error) throw new AppError('Unable to load your saved AI Friend conversation.', 503, 'CHAT_HISTORY_UNAVAILABLE');
  return (data || []).reverse().map((row: any) => ({
    id: row.id, role: row.role, text: row.content, created_at: row.created_at,
  }));
}

export async function saveAiFriendExchange(
  userId: string,
  personality: AiFriendPersonality,
  userMessage: string,
  assistantReply: string,
): Promise<void> {
  const supabase = getSupabase();
  const { error } = await supabase.from('ai_friend_messages').insert([
    { user_id: userId, personality, role: 'user', content: userMessage },
    { user_id: userId, personality, role: 'model', content: assistantReply },
  ]);
  if (error) throw new AppError('AI Friend reply could not be saved. Please try again.', 503, 'CHAT_HISTORY_SAVE_FAILED');
}
