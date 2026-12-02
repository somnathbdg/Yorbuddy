import { Request, Response, NextFunction } from 'express';
import { getSupabase } from '../config/database.js';
import { env } from '../config/env.js';
import { z } from 'zod';
import { BadRequest, NotFound, Forbidden, Conflict } from '../middleware/errorHandler.js';
import { verifyHmacSha256, getRawWebhookBody } from './paymentConfirmation.js';
import Razorpay from 'razorpay';
import { completeWhitestarSandboxOrder, createWhitestarSandboxOrder, isWhitestarSandboxEnabled } from './whitestarPaySandbox.js';

// ========== Razorpay Client ==========
let razorpayInstance: any = null;

function assertRazorpayMode(): void {
  if (env.PAYMENT_ENVIRONMENT === 'test' && !env.RAZORPAY_KEY_ID.startsWith('rzp_test_')) {
    const err = new Error('Razorpay TEST mode requires an rzp_test_ key. Configure TEST credentials before accepting payments.');
    (err as any).statusCode = 503;
    throw err;
  }
  if (env.NODE_ENV === 'production' && env.PAYMENT_ENVIRONMENT === 'production' && env.RAZORPAY_KEY_ID.startsWith('rzp_test_')) {
    const err = new Error('A Razorpay TEST key cannot be used in production payment mode.');
    (err as any).statusCode = 503;
    throw err;
  }
}

function getRazorpay(): any {
  assertRazorpayMode();
  if (razorpayInstance) {
    return razorpayInstance;
  }
  
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    const err = new Error('Razorpay credentials not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in .env file.');
    (err as any).statusCode = 503;
    throw err;
  }
  
  razorpayInstance = new Razorpay({
    key_id: env.RAZORPAY_KEY_ID,
    key_secret: env.RAZORPAY_KEY_SECRET,
  });
  
  return razorpayInstance;
}

// ========== Validation Schemas ==========

const createOrderSchema = z.object({
  booking_id: z.string().uuid('Invalid booking ID'),
}).strict();

const verifyPaymentSchema = z.object({
  razorpay_order_id: z.string().min(1, 'Order ID is required'),
  razorpay_payment_id: z.string().min(1, 'Payment ID is required'),
  razorpay_signature: z.string().min(1, 'Signature is required'),
}).strict();

// ========== Helper Functions ==========

function verifyRazorpaySignature(orderId: string, paymentId: string, signature: string): boolean {
  assertRazorpayMode();
  if (!env.RAZORPAY_KEY_SECRET) {
    const err = new Error('Razorpay Key Secret not configured.');
    (err as any).statusCode = 503;
    throw err;
  }
  return verifyHmacSha256(env.RAZORPAY_KEY_SECRET, orderId + '|' + paymentId, signature);
}

function verifyWebhookSignature(rawBody: string, signature: string): boolean {
  return verifyHmacSha256(env.RAZORPAY_WEBHOOK_SECRET, rawBody, signature);
}

// ========== Controllers ==========

export async function createOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
  if (env.PAYMENT_ENVIRONMENT === 'test' && isWhitestarSandboxEnabled()) {
    const err = new Error('Disable WhitestarPay Sandbox when PAYMENT_ENVIRONMENT is test; Staging must use Razorpay TEST only.');
    (err as any).statusCode = 503;
    throw err;
  }
    const input = createOrderSchema.parse(req.body);
    const userId = req.user!.id;
    const supabase = getSupabase();

    // Fetch booking
    const { data: booking, error: bookingError } = await supabase
      .from('bookings')
      .select('*')
      .eq('id', input.booking_id)
      .single();

    if (bookingError || !booking) {
      throw NotFound('Booking not found.');
    }

    // Verify booking belongs to user
    if (booking.user_id !== userId) {
      throw Forbidden('You do not have permission to pay for this booking.');
    }

    // Verify booking is payable
    if (booking.status === 'cancelled' || booking.status === 'rejected') {
      throw BadRequest('Cannot pay for a cancelled or rejected booking.');
    }

    // Verify booking is not expired
    if (booking.status === 'expired') {
      throw BadRequest('This booking has expired. Please create a new booking.');
    }

    // Check if pending booking has passed its expires_at timestamp
    if (booking.status === 'pending' && booking.expires_at && new Date(booking.expires_at) < new Date()) {
      // Auto-expire the booking
      await supabase
        .from('bookings')
        .update({ status: 'expired' })
        .eq('id', booking.id);
      throw BadRequest('This booking has expired. Please create a new booking.');
    }

    // Check if payment already exists and is successful
    const { data: existingPayment } = await supabase
      .from('payments')
      .select('*')
      .eq('booking_id', input.booking_id)
      .eq('status', 'success')
      .single();

    if (existingPayment) {
      throw Conflict('Payment already completed for this booking.');
    }

    // Check for any pending payment (idempotency - reuse existing order)
    const { data: pendingPayment } = await supabase
      .from('payments')
      .select('*')
      .eq('booking_id', input.booking_id)
      .eq('status', 'created')
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    if (pendingPayment) {
      // Return existing pending order instead of creating a new one
      res.status(200).json({
        data: {
          order_id: pendingPayment.razorpay_order_id,
          amount: booking.total_amount * 100,
          currency: 'INR',
          key_id: env.RAZORPAY_KEY_ID,
          booking_code: booking.booking_code,
        },
        message: 'Existing order reused.',
      });
      return;
    }

    // Amount is in paise (Razorpay uses smallest currency unit)
    const amountInPaise = booking.total_amount * 100;

    // Sandbox-only first-party orchestration. The backend holds the project key;
    // the browser receives only a non-secret UI marker and local order reference.
    if (isWhitestarSandboxEnabled()) {
      const order = await createWhitestarSandboxOrder({
        projectOrderRef: `booking:${booking.id}`,
        amountMinor: amountInPaise,
        description: `YorBuddy booking ${booking.booking_code}`,
        idempotencyKey: `yorbuddy-booking-${booking.id}`,
      });
      const { error: sandboxPaymentError } = await supabase.from('payments').insert({
        user_id: userId,
        booking_id: booking.id,
        payment_type: 'booking',
        amount: booking.total_amount,
        currency: 'INR',
        razorpay_order_id: order.orderRef,
        status: 'created',
      });
      if (sandboxPaymentError) throw sandboxPaymentError;
      res.status(201).json({
        data: {
          order_id: order.orderRef,
          amount: order.amountMinor,
          currency: order.currency,
          key_id: 'wsp_sandbox',
          booking_code: booking.booking_code,
          sandbox: true,
        },
        message: 'WhitestarPay sandbox order created.',
      });
      return;
    }

    // Production and legacy staging path remains Razorpay-backed.
    const razorpay = getRazorpay();
    const order = await razorpay.orders.create({
      amount: amountInPaise,
      currency: 'INR',
      receipt: booking.booking_code,
      notes: { booking_id: booking.id, user_id: userId },
    });

    // Store payment record
    const { error: paymentError } = await supabase
      .from('payments')
      .insert({
        user_id: userId,
        booking_id: booking.id,
        payment_type: 'booking',
        amount: booking.total_amount,
        currency: 'INR',
        razorpay_order_id: order.id,
        status: 'created',
      });

    if (paymentError) {
      throw paymentError;
    }

    res.status(201).json({
      data: {
        order_id: order.id,
        amount: order.amount,
        currency: order.currency,
        key_id: env.RAZORPAY_KEY_ID,
        booking_code: booking.booking_code,
      },
      message: 'Order created successfully',
    });
  } catch (err: any) {
    next(err);
  }
}

export async function verifyPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
  if (env.PAYMENT_ENVIRONMENT === 'test' && isWhitestarSandboxEnabled()) {
    const err = new Error('Disable WhitestarPay Sandbox when PAYMENT_ENVIRONMENT is test; Staging must use Razorpay TEST only.');
    (err as any).statusCode = 503;
    throw err;
  }
    const input = verifyPaymentSchema.parse(req.body);
    const userId = req.user!.id;
    const supabase = getSupabase();

    const { data: payment, error: paymentError } = await supabase
      .from('payments')
      .select('*')
      .eq('razorpay_order_id', input.razorpay_order_id)
      .single();

    if (paymentError || !payment) {
      throw NotFound('Payment record not found.');
    }

    if (payment.user_id !== userId) {
      throw Forbidden('You do not have permission to verify this payment.');
    }

    if (input.razorpay_order_id.startsWith('wsp_sbx_')) {
      if (!isWhitestarSandboxEnabled()) throw BadRequest('WhitestarPay sandbox verification is disabled.');
      const completed = await completeWhitestarSandboxOrder(input.razorpay_order_id);
      if (!completed.simulated || completed.status !== 'succeeded' || completed.currency !== 'INR' ||
          completed.amountMinor !== Math.round(Number(payment.amount) * 100) ||
          !/^sim_pay_[a-f0-9]{32}$/.test(completed.paymentRef)) {
        throw BadRequest('WhitestarPay sandbox payment reconciliation failed.');
      }
      const { data: booking, error: bookingFetchError } = await supabase
        .from('bookings').select('id, status').eq('id', payment.booking_id).single();
      if (bookingFetchError || !booking) throw NotFound('Associated booking not found.');
      if (['expired', 'cancelled', 'rejected'].includes(booking.status)) {
        throw BadRequest('Cannot confirm payment for an expired or cancelled booking.');
      }
      const { error: confirmationError } = await supabase.rpc('confirm_booking_payment', {
        p_payment_record_id: payment.id,
        p_razorpay_payment_id: completed.paymentRef,
        p_razorpay_signature: null,
      });
      if (confirmationError) {
        console.error('[PAYMENT] WhitestarPay sandbox confirmation failed:', confirmationError.message);
        throw Conflict('Sandbox payment could not be reconciled safely.');
      }
      await supabase.from('payments').update({ payment_method: 'whitestarpay_sandbox' }).eq('id', payment.id);
      res.status(200).json({
        data: { payment_id: completed.paymentRef, order_id: input.razorpay_order_id, status: 'success', sandbox: true },
        message: 'WhitestarPay sandbox payment verified.',
      });
      return;
    }

    // Verify Razorpay signature before any state transition, including replays.
    const isValid = verifyRazorpaySignature(
      input.razorpay_order_id,
      input.razorpay_payment_id,
      input.razorpay_signature
    );
    if (!isValid) {
      throw BadRequest('Invalid payment signature. Payment verification failed.');
    }

    if (payment.status === 'success' && payment.razorpay_payment_id !== input.razorpay_payment_id) {
      throw Conflict('This order is already paid with a different payment ID.');
    }

    // Fetch the booking to check if it's expired before confirming
    const { data: booking, error: bookingFetchError } = await supabase
      .from('bookings')
      .select('id, status')
      .eq('id', payment.booking_id)
      .single();

    if (bookingFetchError || !booking) {
      throw NotFound('Associated booking not found.');
    }

    if (booking.status === 'expired') {
      throw BadRequest('Cannot confirm payment for an expired booking.');
    }

    if (booking.status === 'cancelled' || booking.status === 'rejected') {
      throw BadRequest('Cannot confirm payment for a cancelled or rejected booking.');
    }

    // The database function serializes concurrent client/webhook callbacks and
    // commits payment success + booking confirmation in one transaction.
    const { error: confirmationError } = await supabase.rpc('confirm_booking_payment', {
      p_payment_record_id: payment.id,
      p_razorpay_payment_id: input.razorpay_payment_id,
      p_razorpay_signature: input.razorpay_signature,
    });
    if (confirmationError) {
      console.error('[PAYMENT] Atomic booking confirmation failed:', confirmationError.message);
      throw Conflict('Payment could not be reconciled safely. Please contact support before retrying.');
    }

    res.status(200).json({
      data: {
        payment_id: input.razorpay_payment_id,
        order_id: input.razorpay_order_id,
        status: 'success',
      },
      message: 'Payment verified successfully.',
    });
  } catch (err: any) {
    next(err);
  }
}

export async function handleWebhook(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const signature = req.headers['x-razorpay-signature'] as string;
    if (!signature) {
      res.status(400).json({ error: 'Missing signature' });
      return;
    }

    // Webhook secret must be configured in production
    if (!env.RAZORPAY_WEBHOOK_SECRET) {
      console.error('[WEBHOOK] RAZORPAY_WEBHOOK_SECRET not configured. Webhook rejected.');
      res.status(400).json({ error: 'Webhook not configured' });
      return;
    }

    const rawBody = getRawWebhookBody((req as any).rawBody);
    if (rawBody === null) {
      res.status(400).json({ error: 'Original webhook body unavailable' });
      return;
    }

    const isValid = verifyWebhookSignature(rawBody, signature);

    if (!isValid) {
      res.status(400).json({ error: 'Invalid signature' });
      return;
    }

    let payload: any;
    try {
      payload = typeof rawBody === 'string' ? JSON.parse(rawBody) : req.body;
    } catch {
      res.status(400).json({ error: 'Invalid JSON' });
      return;
    }

    const event = payload.event;
    const paymentPayload = payload.payload;
    const supabase = getSupabase();

    switch (event) {
      case 'payment.captured':
      case 'order.paid': {
        const orderId = paymentPayload?.payment?.entity?.order_id || paymentPayload?.order?.entity?.id;
        const paymentId = paymentPayload?.payment?.entity?.id;

        if (typeof orderId !== 'string' || typeof paymentId !== 'string' || !paymentId) {
          throw BadRequest('Webhook capture event is missing its order or payment ID.');
        }

        const { data: payment, error: paymentLookupError } = await supabase
          .from('payments')
          .select('id, status, razorpay_payment_id')
          .eq('razorpay_order_id', orderId)
          .maybeSingle();

        if (paymentLookupError) throw paymentLookupError;
        if (payment && payment.status === 'success' && payment.razorpay_payment_id !== paymentId) {
          console.error('[WEBHOOK] Conflicting payment ID for an already successful order:', orderId);
          break;
        }
        if (payment) {
          const { error: confirmationError } = await supabase.rpc('confirm_booking_payment', {
            p_payment_record_id: payment.id,
            p_razorpay_payment_id: paymentId,
            p_razorpay_signature: null,
          });
          if (confirmationError) {
            console.error('[WEBHOOK] Atomic booking confirmation failed:', confirmationError.message);
            throw confirmationError;
          }
        } else {
          console.warn('[WEBHOOK] No local payment record for captured order:', orderId);
        }
        break;
      }
      case 'payment.failed': {
        const orderId = paymentPayload?.payment?.entity?.order_id;

        if (typeof orderId !== 'string' || !orderId) {
          throw BadRequest('Webhook failure event is missing its order ID.');
        }

        // A delayed failure event must never downgrade success or another terminal state.
        const { error: failureUpdateError } = await supabase
          .from('payments')
          .update({ status: 'failed' })
          .eq('razorpay_order_id', orderId)
          .in('status', ['initiated', 'created', 'pending', 'processing']);
        if (failureUpdateError) throw failureUpdateError;
        break;
      }
      default:
        break;
    }

    res.status(200).json({ status: 'ok' });
  } catch (err) {
    next(err);
  }
}

export async function getPaymentStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { booking_id } = req.params;
    const userId = req.user!.id;
    const supabase = getSupabase();

    const { data: booking } = await supabase
      .from('bookings')
      .select('id, user_id')
      .eq('id', booking_id)
      .single();

    if (!booking || booking.user_id !== userId) {
      throw Forbidden('Access denied.');
    }

    const { data: payment } = await supabase
      .from('payments')
      .select('*')
      .eq('booking_id', booking_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    res.status(200).json({
      data: payment || null,
    });
  } catch (err) {
    next(err);
  }
}

export { createOrderSchema, verifyPaymentSchema };
