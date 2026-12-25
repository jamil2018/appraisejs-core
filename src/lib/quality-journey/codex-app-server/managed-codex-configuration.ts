export const managedCodexModel = 'gpt-6.1-sol'

/** Every optional Codex tool is off except the Code Mode host that runs the scoped worker tools. */
export const managedCodexFeatures = Object.freeze({
  shell_tool: false,
  apps: false,
  async_compaction: false,
  code_mode: false,
  code_mode_only: false,
  code_mode_prewarm: false,
  // Codex 0.169.1 enables legacy incremental tool discovery by default.
  incremental_tools_legacy: false,
  goals: false,
  multi_agent: false,
  multi_agent_v2: false,
  wake_on_agent_messages: false,
  sleep_tool: false,
  memories: false,
  view_image: false,
  hooks: false,
  remote_plugin: false,
  // The pinned app-server reports these enabled-by-default features in config/read.
  api_key_cyber_access_programs: false,
  api_key_model_discovery: false,
  auth_elicitation: false,
  mentions_v2: false,
  tool_suggest: false,
  // The pinned feature serializer reports this optional setting as null unless set.
  network_proxy: false,
  code_mode_host: true,
  code_mode_host_grpc: false,
  code_mode_host_output_truncation: false,
  shell_snapshot: false,
  shell_snapshot_v2: false,
})
