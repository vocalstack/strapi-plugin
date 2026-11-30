// The plugin as its README sets it up, pointed at the VocalStack the run uses. No apiKey here:
// the test pastes one in Settings → VocalStack.
module.exports = ({ env }) => ({
  vocalstack: {
    enabled: true,
    config: {
      apiURL: env('VOCALSTACK_API_URL'),
      autoTranscribe: env.bool('VOCALSTACK_AUTO_TRANSCRIBE', false),
    },
  },
});
