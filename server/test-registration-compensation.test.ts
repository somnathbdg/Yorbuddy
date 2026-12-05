import test from 'node:test';
import assert from 'node:assert/strict';
import { compensateAiFriendRegistration } from './src/services/aiFriendRegistration.js';

function successfulCleanup() {
  return async () => ({ error: null });
}

test('standard registration rollback removes user and free access when refresh-token insert fails', async () => {
  const calls: string[] = [];
  const originalError = new Error('refresh token insert failed');
  let tokenId: string | null = null;

  await assert.rejects(async () => {
    try {
      // Mirrors the normal registration sequence after the user row is inserted.
      tokenId = 'refresh-token-1';
      throw originalError;
    } catch (error) {
      await compensateAiFriendRegistration({
        userId: 'new-user-1',
        tokenId,
        deleteRefreshToken: async () => { calls.push('refresh-token:new-user-1:refresh-token-1'); return { error: null }; },
        deleteFreeAccess: async () => { calls.push('free-access:new-user-1'); return { error: null }; },
        deleteUser: async () => { calls.push('user:new-user-1'); return { error: null }; },
      });
      throw error;
    }
  }, error => error === originalError);

  assert.deepEqual(calls, [
    'refresh-token:new-user-1:refresh-token-1',
    'free-access:new-user-1',
    'user:new-user-1',
  ]);
});

test('standard registration rollback removes user and refresh token when free-access assignment fails', async () => {
  const calls: string[] = [];
  const originalError = new Error('free access assignment failed');

  await assert.rejects(async () => {
    try {
      throw originalError;
    } catch (error) {
      await compensateAiFriendRegistration({
        userId: 'new-user-2',
        tokenId: 'refresh-token-2',
        deleteRefreshToken: async () => { calls.push('refresh-token'); return { error: null }; },
        deleteFreeAccess: async () => { calls.push('free-access'); return { error: null }; },
        deleteUser: async () => { calls.push('user'); return { error: null }; },
      });
      throw error;
    }
  }, error => error === originalError);

  assert.deepEqual(calls, ['refresh-token', 'free-access', 'user']);
});

test('standard registration rollback handles failure before token creation', async () => {
  const calls: string[] = [];

  await compensateAiFriendRegistration({
    userId: 'new-user-3',
    tokenId: null,
    deleteRefreshToken: async () => { calls.push('refresh-token'); return { error: null }; },
    deleteFreeAccess: async () => { calls.push('free-access'); return { error: null }; },
    deleteUser: async () => { calls.push('user'); return { error: null }; },
  });

  assert.deepEqual(calls, ['free-access', 'user']);
});

test('cleanup failures are logged and do not replace the original registration error', async () => {
  const logged: unknown[][] = [];
  const originalError = new Error('registration setup failed');

  await assert.rejects(async () => {
    try {
      throw originalError;
    } catch (error) {
      await compensateAiFriendRegistration({
        userId: 'new-user-4',
        tokenId: 'refresh-token-4',
        deleteRefreshToken: async () => ({ error: { message: 'token cleanup failed' } }),
        deleteFreeAccess: successfulCleanup(),
        deleteUser: async () => { throw new Error('user cleanup failed'); },
        logger: { error: (...args: unknown[]) => logged.push(args) },
      });
      throw error;
    }
  }, error => error === originalError);

  assert.equal(logged.length, 1);
  assert.match(String(logged[0][0]), /Compensating cleanup incomplete/);
  assert.match(String(logged[0][1]), /token cleanup failed/);
  assert.match(String(logged[0][1]), /user cleanup failed/);
});
