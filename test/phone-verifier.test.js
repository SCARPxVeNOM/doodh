import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhoneVerifier } from '../server/phone-verifier.js';

const service = 'VA' + '1'.repeat(32);
const config = {TWILIO_ACCOUNT_SID:'AC' + '2'.repeat(32), TWILIO_AUTH_TOKEN:'test-only', TWILIO_VERIFY_SERVICE_SID:service};
const phone = '+919000000001';

test('Twilio Verify sends SMS and accepts only an approval for this service and phone', async () => {
  const requests = [];
  let decision = {status:'approved', to:phone, service_sid:service};
  let httpStatus = 200;
  const verifier = createPhoneVerifier(config, async (url, options) => {
    requests.push({url, options});
    return new Response(JSON.stringify(decision), {status:httpStatus});
  });
  await verifier.start(phone);
  assert.equal(requests[0].url, 'https://verify.twilio.com/v2/Services/' + service + '/Verifications');
  assert.deepEqual(Object.fromEntries(requests[0].options.body), {To:phone,Channel:'sms'});
  assert.equal(await verifier.verify(phone, '123456'), true);
  assert.equal(requests[1].url, 'https://verify.twilio.com/v2/Services/' + service + '/VerificationCheck');
  assert.deepEqual(Object.fromEntries(requests[1].options.body), {To:phone,Code:'123456'});
  for (const changes of [{to:'+919000000002'}, {status:'pending'}, {service_sid:'other'}]) {
    const original = decision;
    decision = {...decision, ...changes};
    assert.equal(await verifier.verify(phone, '123456'), false);
    decision = original;
  }
  httpStatus = 404;
  assert.equal(await verifier.verify(phone, '123456'), false);
  httpStatus = 503;
  await assert.rejects(verifier.verify(phone, '123456'), {status:503});
});
