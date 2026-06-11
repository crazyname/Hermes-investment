import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { mkdtempSync } from "fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  hermesHome: "",
  desktopConfig: {} as Record<string, unknown>,
  connectionMode: "local" as "local" | "remote" | "ssh",
}));

vi.mock("../src/main/installer", () => ({
  getEnhancedPath: () => process.env.PATH || "",
  get HERMES_HOME() {
    return state.hermesHome;
  },
  HERMES_PYTHON: process.execPath,
  hermesCliArgs: (args: string[] = []) => ["-e", "process.exit(0)", ...args],
}));

vi.mock("../src/main/config", () => ({
  getConnectionConfig: () => ({
    mode: state.connectionMode,
    remoteUrl: "",
    apiKey: "",
    ssh: {},
  }),
  readDesktopConfig: () => state.desktopConfig,
  writeDesktopConfig: (data: Record<string, unknown>) => {
    state.desktopConfig = { ...data };
  },
}));

vi.mock("../src/main/utils", async () => {
  const fs = await import("fs");
  const path = await import("path");
  return {
    profileHome: (profile?: string) =>
      profile && profile !== "default"
        ? path.join(state.hermesHome, "profiles", profile)
        : state.hermesHome,
    profilePaths: (profile?: string) => {
      const home =
        profile && profile !== "default"
          ? path.join(state.hermesHome, "profiles", profile)
          : state.hermesHome;
      return {
        home,
        envFile: path.join(home, ".env"),
        configFile: path.join(home, "config.yaml"),
      };
    },
    safeWriteFile: (filePath: string, content: string) => {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content, "utf-8");
    },
  };
});

vi.mock("../src/main/process-options", () => ({
  HIDDEN_SUBPROCESS_OPTIONS: {},
}));

import {
  __test__,
  enableInvestmentAssistant,
  getInvestmentAssistantStatus,
  installInvestmentAssistant,
  resolveInvestmentProjectPath,
  setInvestmentAssistantProjectPath,
} from "../src/main/investment-assistant";

function makeProject(root: string): void {
  mkdirSync(join(root, ".hermes", "plugins", "personal-investment-assistant"), {
    recursive: true,
  });
  writeFileSync(
    join(
      root,
      ".hermes",
      "plugins",
      "personal-investment-assistant",
      "plugin.yaml",
    ),
    "name: personal-investment-assistant\n",
  );
  writeFileSync(
    join(
      root,
      ".hermes",
      "plugins",
      "personal-investment-assistant",
      "__init__.py",
    ),
    "",
  );
  mkdirSync(join(root, "hermes_skill", "personal-investment-assistant"), {
    recursive: true,
  });
  writeFileSync(
    join(root, "hermes_skill", "personal-investment-assistant", "SKILL.md"),
    "# Personal Investment Assistant\n",
  );
  mkdirSync(join(root, "agent", "hermes_integration"), { recursive: true });
  writeFileSync(join(root, "agent", "hermes_integration", "toolset.py"), "");
}

describe("investment assistant integration", () => {
  beforeEach(() => {
    state.hermesHome = mkdtempSync(join(tmpdir(), "hermes-home-"));
    state.desktopConfig = {};
    state.connectionMode = "local";
    delete process.env.INVESTMENT_ASSISTANT_PROJECT_PATH;
  });

  it("resolves the project path from env before saved desktop config", () => {
    state.desktopConfig = { investmentAssistantProjectPath: "C:\\saved" };
    process.env.INVESTMENT_ASSISTANT_PROJECT_PATH = "C:\\from-env";

    expect(resolveInvestmentProjectPath()).toBe("C:\\from-env");
  });

  it("persists a selected project path and reports missing project files", () => {
    const project = mkdtempSync(join(tmpdir(), "investment-project-"));
    const status = setInvestmentAssistantProjectPath(project);

    expect(resolveInvestmentProjectPath()).toBe(project);
    expect(status.validProject).toBe(false);
    expect(status.missing).toContain("pluginManifest");
  });

  it("installs only plugin and skill under the active profile and writes repo_path", () => {
    const project = mkdtempSync(join(tmpdir(), "investment-project-"));
    makeProject(project);
    setInvestmentAssistantProjectPath(project);

    const result = installInvestmentAssistant("investor");

    expect(result.success).toBe(true);
    expect(result.status.pluginInstalled).toBe(true);
    expect(result.status.skillInstalled).toBe(true);
    expect(result.status.pluginPath).toContain(
      join("profiles", "investor", "plugins", "personal-investment-assistant"),
    );
    expect(result.status.skillPath).toContain(
      join("profiles", "investor", "skills", "personal-investment-assistant"),
    );
    expect(
      readFileSync(join(result.status.pluginPath, "repo_path.txt"), "utf-8"),
    ).toBe(project);
  });

  it("enables plugin and CLI toolset idempotently", () => {
    const project = mkdtempSync(join(tmpdir(), "investment-project-"));
    makeProject(project);
    setInvestmentAssistantProjectPath(project);
    installInvestmentAssistant();

    const first = enableInvestmentAssistant();
    const second = enableInvestmentAssistant();
    const config = readFileSync(join(state.hermesHome, "config.yaml"), "utf-8");

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(config.match(/personal-investment-assistant/g)).toHaveLength(1);
    expect(config.match(/plugin_personal_investment_assistant/g)).toHaveLength(
      1,
    );
    expect(getInvestmentAssistantStatus().toolsetEnabled).toBe(true);
  });

  it("keeps path safety checks outside the profile home", () => {
    expect(
      __test__.pathIsInside("C:\\safe\\profile", "C:\\safe\\profile\\plugins"),
    ).toBe(true);
    expect(__test__.pathIsInside("C:\\safe\\profile", "C:\\safe\\other")).toBe(
      false,
    );
  });

  it("refuses install outside local connection mode", () => {
    state.connectionMode = "ssh";
    const result = installInvestmentAssistant();

    expect(result.success).toBe(false);
    expect(result.error).toContain("only supported for local Hermes profiles");
  });
});
