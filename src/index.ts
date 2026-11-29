import { Plugin } from "@opencode/plugin"

// The feature lives in the GUI bundle. This server part only gives the plugin a
// stable id and a place to grow server-side hooks if they are ever needed.
export default Plugin.define({
  id: "prompt-enhance",
  setup() {},
})
