module.exports = ({ env }) => ({
  auth: { secret: env('ADMIN_JWT_SECRET') },
  apiToken: { salt: env('API_TOKEN_SALT') },
  transfer: { token: { salt: env('TRANSFER_TOKEN_SALT') } },
  secrets: { encryptionKey: env('ENCRYPTION_KEY') },
  // One browser logs in on every run; the test must not wait out the login limit.
  rateLimit: { enabled: false },
  flags: { nps: false, promoteEE: false },
});
