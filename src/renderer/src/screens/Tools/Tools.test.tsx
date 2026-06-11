import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Tools from "./Tools";

vi.mock("../../components/useI18n", () => ({
  useI18n: () => ({
    t: (key: string, vars?: Record<string, string | number>) =>
      vars?.name ? `${key} ${vars.name}` : key,
  }),
}));

vi.mock("../Skills/Skills", () => ({
  default: () => <div>Skills pane</div>,
}));

const investmentStatus = {
  projectPath: "D:\\enze\\Documents\\ai-investment-assistant",
  projectExists: true,
  validProject: true,
  missing: [],
  pluginInstalled: false,
  skillInstalled: false,
  pluginEnabled: false,
  toolsetEnabled: false,
  dbPath:
    "D:\\enze\\Documents\\ai-investment-assistant\\agent\\invest_memory.db",
  profileHome: "C:\\Users\\enze\\.hermes",
  pluginPath:
    "C:\\Users\\enze\\.hermes\\plugins\\personal-investment-assistant",
  skillPath: "C:\\Users\\enze\\.hermes\\skills\\personal-investment-assistant",
  command:
    "hermes chat --toolsets plugin_personal_investment_assistant --skills personal-investment-assistant:personal-investment-assistant",
};

function installHermesApi(overrides: Record<string, unknown> = {}): void {
  Object.defineProperty(window, "hermesAPI", {
    configurable: true,
    value: {
      getToolsets: vi.fn().mockResolvedValue([]),
      listMcpServers: vi.fn().mockResolvedValue([]),
      getInvestmentAssistantStatus: vi.fn().mockResolvedValue(investmentStatus),
      installInvestmentAssistant: vi.fn().mockResolvedValue({
        success: true,
        status: {
          ...investmentStatus,
          pluginInstalled: true,
          skillInstalled: true,
        },
      }),
      enableInvestmentAssistant: vi.fn().mockResolvedValue({
        success: true,
        status: {
          ...investmentStatus,
          pluginInstalled: true,
          skillInstalled: true,
          pluginEnabled: true,
          toolsetEnabled: true,
        },
      }),
      setInvestmentAssistantProjectPath: vi.fn(),
      selectFolder: vi.fn(),
      copyToClipboard: vi.fn(),
      addMcpServer: vi.fn(),
      removeMcpServer: vi.fn(),
      setMcpServerEnabled: vi.fn(),
      testMcpServer: vi.fn(),
      ...overrides,
    },
  });
}

describe("Tools investment integration", () => {
  beforeEach(() => {
    installHermesApi();
  });

  it("loads and displays investment assistant status", async () => {
    render(<Tools visible />);

    fireEvent.click(await screen.findByRole("button", { name: /Investment/i }));

    expect(
      await screen.findByText("Personal Investment Assistant"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("D:\\enze\\Documents\\ai-investment-assistant"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/plugin_personal_investment_assistant/),
    ).toBeInTheDocument();
  });

  it("calls install and enable actions from the Investment tab", async () => {
    render(<Tools visible profile="investor" />);

    fireEvent.click(await screen.findByRole("button", { name: /Investment/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Install \/ update/i }),
    );

    await waitFor(() => {
      expect(window.hermesAPI.installInvestmentAssistant).toHaveBeenCalledWith(
        "investor",
      );
    });

    fireEvent.click(await screen.findByRole("button", { name: /^Enable$/i }));

    await waitFor(() => {
      expect(window.hermesAPI.enableInvestmentAssistant).toHaveBeenCalledWith(
        "investor",
      );
    });
  });
});
