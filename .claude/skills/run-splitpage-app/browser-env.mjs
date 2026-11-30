// why: with a Windows compatibility layer set, Edge relaunches itself and exits, so the runner
// loses both the process it started and the stderr line that names its CDP port
export function browserEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== "__COMPAT_LAYER"));
}
