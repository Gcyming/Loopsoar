/** buildExecEnv 缺失 PATH 时的兜底值（单独成文件避免循环依赖）。 */
export const DEFAULT_PATH_PLACEHOLDER =
  "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
