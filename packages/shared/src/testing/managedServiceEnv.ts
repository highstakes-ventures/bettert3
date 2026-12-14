// A temporary T3 home alone leaves the test server connected to the agent's live services.
export function clearManagedServiceEnv(env: NodeJS.ProcessEnv) {
  for (const name of [
    "T3CODE_HOME",
    "T3_BOOT_SERVICE_UNIT",
    "T3_SERVICE_LAUNCHER_CONTEXT",
    "MATION_OWNS_SCHEDULES",
    "MATION_URL",
    "MATION_SERVICE_TOKEN",
    "MATION_SERVICE_TOKEN_FILE",
    "TODO_URL",
    "TODO_SERVICE_TOKEN",
    "TODO_SERVICE_TOKEN_FILE",
  ]) {
    delete env[name];
  }
}
