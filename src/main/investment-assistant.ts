import { execFileSync } from "child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "fs";
import { isAbsolute, join, relative, resolve } from "path";
import { homedir } from "os";
import {
  getEnhancedPath,
  HERMES_HOME,
  HERMES_PYTHON,
  hermesCliArgs,
} from "./installer";
import { profileHome, profilePaths, safeWriteFile } from "./utils";
import {
  getConnectionConfig,
  readDesktopConfig,
  writeDesktopConfig,
} from "./config";
import { HIDDEN_SUBPROCESS_OPTIONS } from "./process-options";

export const INVESTMENT_PLUGIN_NAME = "personal-investment-assistant";
export const INVESTMENT_TOOLSET_NAME = "plugin_personal_investment_assistant";
export const INVESTMENT_SKILL_NAME =
  "personal-investment-assistant:personal-investment-assistant";
export const INVESTMENT_CHAT_COMMAND = `hermes chat --toolsets ${INVESTMENT_TOOLSET_NAME} --skills ${INVESTMENT_SKILL_NAME}`;

const DEFAULT_PROJECT_PATH =
  process.platform === "win32"
    ? "D:\\enze\\Documents\\ai-investment-assistant"
    : join(homedir(), "Documents", "ai-investment-assistant");
const DESKTOP_CONFIG_KEY = "investmentAssistantProjectPath";

export interface InvestmentAssistantStatus {
  projectPath: string;
  projectExists: boolean;
  validProject: boolean;
  missing: string[];
  pluginInstalled: boolean;
  skillInstalled: boolean;
  pluginEnabled: boolean;
  toolsetEnabled: boolean;
  dbPath: string;
  profileHome: string;
  pluginPath: string;
  skillPath: string;
  command: string;
}

export interface InvestmentAssistantOperationResult {
  success: boolean;
  status: InvestmentAssistantStatus;
  error?: string;
}

function normalizePath(input: string): string {
  const trimmed = input.trim();
  const absolute = isAbsolute(trimmed) ? trimmed : resolve(trimmed);
  return resolve(absolute);
}

export function resolveInvestmentProjectPath(): string {
  const envPath = process.env.INVESTMENT_ASSISTANT_PROJECT_PATH?.trim();
  if (envPath) return normalizePath(envPath);

  const configured = readDesktopConfig()[DESKTOP_CONFIG_KEY];
  if (typeof configured === "string" && configured.trim()) {
    return normalizePath(configured);
  }

  return normalizePath(DEFAULT_PROJECT_PATH);
}

export function setInvestmentAssistantProjectPath(
  path: string,
): InvestmentAssistantStatus {
  const nextPath = normalizePath(path);
  const data = readDesktopConfig();
  data[DESKTOP_CONFIG_KEY] = nextPath;
  writeDesktopConfig(data);
  return getInvestmentAssistantStatus();
}

function requiredProjectPaths(projectPath: string): Record<string, string> {
  return {
    plugin: join(projectPath, ".hermes", "plugins", INVESTMENT_PLUGIN_NAME),
    pluginManifest: join(
      projectPath,
      ".hermes",
      "plugins",
      INVESTMENT_PLUGIN_NAME,
      "plugin.yaml",
    ),
    skill: join(projectPath, "hermes_skill", INVESTMENT_PLUGIN_NAME),
    skillFile: join(
      projectPath,
      "hermes_skill",
      INVESTMENT_PLUGIN_NAME,
      "SKILL.md",
    ),
    toolset: join(projectPath, "agent", "hermes_integration", "toolset.py"),
  };
}

function missingProjectPaths(projectPath: string): string[] {
  const paths = requiredProjectPaths(projectPath);
  return Object.entries(paths)
    .filter(([, path]) => !existsSync(path))
    .map(([name]) => name);
}

function pathIsInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!!rel && !rel.startsWith("..") && !isAbsolute(rel));
}

function assertTargetUnderProfile(
  profileHomePath: string,
  targetPath: string,
): void {
  if (!pathIsInside(profileHomePath, targetPath)) {
    throw new Error(
      `Refusing to modify a path outside Hermes profile home: ${targetPath}`,
    );
  }
}

function targetPaths(profile?: string): {
  home: string;
  plugin: string;
  skill: string;
} {
  const home = profileHome(profile);
  return {
    home,
    plugin: join(home, "plugins", INVESTMENT_PLUGIN_NAME),
    skill: join(home, "skills", INVESTMENT_PLUGIN_NAME),
  };
}

function readConfig(profile?: string): string {
  const configFile = profilePaths(profile).configFile;
  if (!existsSync(configFile)) return "";
  return readFileSync(configFile, "utf-8");
}

function pluginEnabledInConfig(content: string): boolean {
  const lines = content.split(/\r?\n/);
  let inPlugins = false;
  let inEnabled = false;

  for (const line of lines) {
    const trimmed = line.trimEnd();
    if (/^\s*plugins\s*:/.test(trimmed)) {
      inPlugins = true;
      inEnabled = false;
      continue;
    }
    if (inPlugins && /^\S/.test(trimmed) && trimmed !== "") {
      inPlugins = false;
      inEnabled = false;
    }
    if (!inPlugins) continue;
    if (/^\s+enabled\s*:/.test(trimmed)) {
      inEnabled = true;
      continue;
    }
    if (inEnabled && /^\s+[A-Za-z0-9_-]+\s*:/.test(trimmed)) {
      inEnabled = false;
    }
    if (
      inEnabled &&
      new RegExp(`^\\s*-\\s+${INVESTMENT_PLUGIN_NAME}\\s*$`).test(trimmed)
    ) {
      return true;
    }
  }

  return false;
}

function ensurePluginEnabledInConfig(
  content: string,
  pluginName: string,
): string {
  if (pluginEnabledInConfig(content)) return content;
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content ? content.split(/\r?\n/) : [];
  const pluginsIndex = lines.findIndex((line) =>
    /^\s*plugins\s*:/.test(line.trimEnd()),
  );

  if (pluginsIndex < 0) {
    const prefix = content.trimEnd();
    const sep = prefix ? `${newline}${newline}` : "";
    return `${prefix}${sep}plugins:${newline}  enabled:${newline}    - ${pluginName}${newline}`;
  }

  let blockEnd = lines.length;
  for (let i = pluginsIndex + 1; i < lines.length; i++) {
    if (lines[i].trim() !== "" && /^\S/.test(lines[i])) {
      blockEnd = i;
      break;
    }
  }

  const enabledIndex = lines.findIndex(
    (line, index) =>
      index > pluginsIndex &&
      index < blockEnd &&
      /^\s+enabled\s*:/.test(line.trimEnd()),
  );

  if (enabledIndex < 0) {
    lines.splice(pluginsIndex + 1, 0, "  enabled:", `    - ${pluginName}`);
    return lines.join(newline);
  }

  let insertAt = enabledIndex + 1;
  while (insertAt < blockEnd && /^\s+-\s+/.test(lines[insertAt].trimEnd())) {
    insertAt++;
  }
  lines.splice(insertAt, 0, `    - ${pluginName}`);
  return lines.join(newline);
}

function parseCliToolsets(content: string): Set<string> {
  const result = new Set<string>();
  const lines = content.split(/\r?\n/);
  let inPlatformToolsets = false;
  let inCli = false;

  for (const line of lines) {
    const trimmed = line.trimEnd();
    if (/^\s*platform_toolsets\s*:/.test(trimmed)) {
      inPlatformToolsets = true;
      inCli = false;
      continue;
    }
    if (inPlatformToolsets && /^\S/.test(trimmed) && trimmed !== "") {
      break;
    }
    if (!inPlatformToolsets) continue;
    if (/^\s+cli\s*:/.test(trimmed)) {
      inCli = true;
      continue;
    }
    if (inCli && /^\s+[A-Za-z0-9_-]+\s*:/.test(trimmed)) {
      inCli = false;
    }
    if (!inCli) continue;
    const match = trimmed.match(/^\s+-\s+["']?([A-Za-z0-9_-]+)["']?/);
    if (match) result.add(match[1]);
  }

  return result;
}

function ensureCliToolsetInConfig(
  content: string,
  toolsetName: string,
): string {
  if (parseCliToolsets(content).has(toolsetName)) return content;
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content ? content.split(/\r?\n/) : [];
  const platformIndex = lines.findIndex((line) =>
    /^\s*platform_toolsets\s*:/.test(line.trimEnd()),
  );

  if (platformIndex < 0) {
    const prefix = content.trimEnd();
    const sep = prefix ? `${newline}${newline}` : "";
    return `${prefix}${sep}platform_toolsets:${newline}  cli:${newline}      - ${toolsetName}${newline}`;
  }

  const cliIndex = lines.findIndex(
    (line, index) => index > platformIndex && /^ {2}cli\s*:/.test(line),
  );
  if (cliIndex < 0) {
    let insertAt = lines.length;
    for (let i = platformIndex + 1; i < lines.length; i++) {
      if (lines[i].trim() !== "" && /^\S/.test(lines[i])) {
        insertAt = i;
        break;
      }
    }
    lines.splice(insertAt, 0, "  cli:", `      - ${toolsetName}`);
    return lines.join(newline);
  }

  let insertAt = cliIndex + 1;
  while (
    insertAt < lines.length &&
    /^\s+-\s+/.test(lines[insertAt].trimEnd())
  ) {
    insertAt++;
  }
  lines.splice(insertAt, 0, `      - ${toolsetName}`);
  return lines.join(newline);
}

export function getInvestmentAssistantStatus(
  profile?: string,
): InvestmentAssistantStatus {
  const projectPath = resolveInvestmentProjectPath();
  const missing = missingProjectPaths(projectPath);
  const targets = targetPaths(profile);
  const config = readConfig(profile);

  return {
    projectPath,
    projectExists: existsSync(projectPath),
    validProject: existsSync(projectPath) && missing.length === 0,
    missing,
    pluginInstalled: existsSync(join(targets.plugin, "plugin.yaml")),
    skillInstalled: existsSync(join(targets.skill, "SKILL.md")),
    pluginEnabled: pluginEnabledInConfig(config),
    toolsetEnabled: parseCliToolsets(config).has(INVESTMENT_TOOLSET_NAME),
    dbPath: join(projectPath, "agent", "invest_memory.db"),
    profileHome: targets.home,
    pluginPath: targets.plugin,
    skillPath: targets.skill,
    command: INVESTMENT_CHAT_COMMAND,
  };
}

function copyDirectoryInsideProfile(
  source: string,
  target: string,
  profileHomePath: string,
): void {
  if (!existsSync(source) || !statSync(source).isDirectory()) {
    throw new Error(`Source directory not found: ${source}`);
  }
  assertTargetUnderProfile(profileHomePath, target);
  mkdirSync(profileHomePath, { recursive: true });
  mkdirSync(resolve(target, ".."), { recursive: true });
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true });
}

export function installInvestmentAssistant(
  profile?: string,
): InvestmentAssistantOperationResult {
  try {
    if (getConnectionConfig().mode !== "local") {
      throw new Error(
        "Investment assistant installation is only supported for local Hermes profiles.",
      );
    }
    const projectPath = resolveInvestmentProjectPath();
    const missing = missingProjectPaths(projectPath);
    if (!existsSync(projectPath) || missing.length > 0) {
      throw new Error(
        `Investment assistant project is incomplete. Missing: ${missing.join(", ") || projectPath}`,
      );
    }

    const paths = requiredProjectPaths(projectPath);
    const targets = targetPaths(profile);
    copyDirectoryInsideProfile(paths.plugin, targets.plugin, targets.home);
    copyDirectoryInsideProfile(paths.skill, targets.skill, targets.home);
    safeWriteFile(join(targets.plugin, "repo_path.txt"), projectPath);

    return { success: true, status: getInvestmentAssistantStatus(profile) };
  } catch (err) {
    return {
      success: false,
      status: getInvestmentAssistantStatus(profile),
      error: (err as Error).message,
    };
  }
}

function runEnablePluginCli(profile?: string): void {
  const args = hermesCliArgs(["plugins", "enable", INVESTMENT_PLUGIN_NAME]);
  if (profile && profile !== "default") {
    args.splice(process.platform === "win32" ? 2 : 1, 0, "-p", profile);
  }

  execFileSync(HERMES_PYTHON, args, {
    cwd: HERMES_HOME,
    env: {
      ...process.env,
      PATH: getEnhancedPath(),
      HOME: homedir(),
      HERMES_HOME,
    },
    stdio: "pipe",
    timeout: 30000,
    ...HIDDEN_SUBPROCESS_OPTIONS,
  });
}

export function enableInvestmentAssistant(
  profile?: string,
): InvestmentAssistantOperationResult {
  try {
    if (getConnectionConfig().mode !== "local") {
      throw new Error(
        "Investment assistant enabling is only supported for local Hermes profiles.",
      );
    }
    const status = getInvestmentAssistantStatus(profile);
    if (!status.pluginInstalled || !status.skillInstalled) {
      throw new Error(
        "Install the investment assistant plugin and skill before enabling it.",
      );
    }

    try {
      runEnablePluginCli(profile);
    } catch {
      // Some Hermes versions do not expose plugin enable reliably. The config
      // update below still makes the desired state explicit and idempotent.
    }

    const configFile = profilePaths(profile).configFile;
    let content = existsSync(configFile)
      ? readFileSync(configFile, "utf-8")
      : "";
    content = ensurePluginEnabledInConfig(content, INVESTMENT_PLUGIN_NAME);
    content = ensureCliToolsetInConfig(content, INVESTMENT_TOOLSET_NAME);
    safeWriteFile(configFile, content);

    return { success: true, status: getInvestmentAssistantStatus(profile) };
  } catch (err) {
    return {
      success: false,
      status: getInvestmentAssistantStatus(profile),
      error: (err as Error).message,
    };
  }
}

export const __test__ = {
  DEFAULT_PROJECT_PATH,
  ensureCliToolsetInConfig,
  ensurePluginEnabledInConfig,
  parseCliToolsets,
  pluginEnabledInConfig,
  pathIsInside,
};
