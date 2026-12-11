'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { inspectTwilio, requestJson, sample } = require('./voice-test.cjs');

test('provider errors exclude body and credentials', async () => {
  await assert.rejects(() => requestJson('https://api.elevenlabs.io/v2/voices', {}, async () => ({ ok: false, status: 401, json() { throw new Error('SECRET'); } })), error => {
    assert.equal(error.message, 'api.elevenlabs.io : HTTP 401');
    assert.ok(!error.message.includes('SECRET')); return true;
  });
});
test('probe detects trial and existing routes without emitting phone numbers or credentials', async () => {
  const env = { TWILIO_ACCOUNT_SID: 'ACexample', TWILIO_API_KEY_SID: 'SKexample', TWILIO_API_KEY_SECRET: 'not-for-output' };
  const fetcher = async url => ({ ok: true, json: async () => url.includes('IncomingPhoneNumbers') ? {
    incoming_phone_numbers: [{ sid: 'PNexample', phone_number: '+33123456789', capabilities: { voice: true }, voice_url: 'https://existing.example/production' }], next_page_uri: null,
  } : { status: 'active', type: 'Trial' } });
  const result = await inspectTwilio(env, fetcher);
  assert.equal(result.realtime_trial_restriction, true);
  assert.equal(result.voice_numbers[0].has_existing_routing, true);
  assert.ok(!JSON.stringify(result).includes('+33123456789'));
  assert.ok(!JSON.stringify(result).includes('not-for-output'));
});
test('missing credentials prevent any network call', async () => {
  await assert.rejects(() => inspectTwilio({}, () => assert.fail('network called')), /Configuration manquante/);
});
test('truncated Grok output never triggers paid voice generation', async () => {
  let calls = 0;
  const fetcher = async () => { calls++; return { ok: true, json: async () => ({ choices: [{ finish_reason: 'length', message: { content: 'Truncated output' } }] }) }; };
  await assert.rejects(() => sample({ XAI_API_KEY: 'test', ELEVENLABS_API_KEY: 'test', VOICE_TEST_VOICE_ID: 'voice' }, [{ id: 'voice', name: 'Test' }], fetcher), /Reponse Grok/);
  assert.equal(calls, 1);
});
test('TTS HTTP failure does not expose response content', async () => {
  const fetcher = async url => url.includes('chat/completions') ? { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: 'Bonjour, ceci est un test.' } }] }) } : { ok: false, status: 403, text: async () => 'SECRET' };
  await assert.rejects(() => sample({ XAI_API_KEY: 'test', ELEVENLABS_API_KEY: 'test', VOICE_TEST_VOICE_ID: 'voice' }, [{ id: 'voice', name: 'Test' }], fetcher), { message: 'ElevenLabs TTS : HTTP 403' });
});

test('invalid voice settings prevent paid generation', async () => {
  await assert.rejects(() => sample({ XAI_API_KEY: 'test', ELEVENLABS_API_KEY: 'test', VOICE_TEST_VOICE_ID: 'voice', VOICE_TEST_STABILITY: '1.5' }, [{ id: 'voice', name: 'Test' }], () => assert.fail('network called')), /Configuration manquante ou invalide/);
});
