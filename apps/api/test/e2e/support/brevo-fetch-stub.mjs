const nativeFetch = globalThis.fetch.bind(globalThis);

globalThis.fetch = async (input, init) => {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  if (url !== 'https://api.brevo.com/v3/smtp/email') return nativeFetch(input, init);

  const body = JSON.parse(String(init?.body ?? '{}'));
  const fail = body.to?.some((recipient) => recipient.email === 'provider-fail@test.dev');
  return new Response(fail ? '{"message":"stubbed provider failure"}' : '{"messageId":"stubbed"}', {
    status: fail ? 422 : 201,
    headers: { 'content-type': 'application/json' },
  });
};
