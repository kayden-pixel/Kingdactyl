import type { PlayerSummary, ServerStatus } from '../contract.js';

/**
 * Optional integration point for OmniPanel Private.
 *
 * KingDactyl works on its own. This module defines the shape of the
 * interface that OmniPanel Private can implement so it can contribute
 * richer player statistics and take over parts of server management
 * without KingDactyl changing.
 *
 * The integration is deliberately narrow: OmniPanel supplies data, and
 * KingDactyl keeps ownership of the process, the files and the
 * permissions. That way the two can be upgraded independently.
 */
export interface OmniPanelAdapter {
  /** Human-readable name, shown in the panel's integration list. */
  readonly name: string;

  /**
   * Called once at startup. Throwing here disables the integration and
   * the panel continues without it, so a broken OmniPanel cannot take
   * the management panel down with it.
   */
  connect(): Promise<void>;

  /** Called when the panel shuts down. */
  disconnect?(): Promise<void>;

  /**
   * Extra player statistics OmniPanel knows about.
   *
   * The base player fields come from the Minecraft server itself, so an
   * adapter only adds to them.
   */
  enrichPlayers?(players: PlayerSummary[]): Promise<Partial<PlayerSummary>[]>;

  /** True when OmniPanel is currently connected. */
  readonly connected: boolean;
}

/**
 * The default adapter, used when OmniPanel is not installed.
 *
 * It contributes nothing and reports itself as disconnected, so every
 * part of the panel behaves exactly as it does without OmniPanel.
 */
export class NoopOmniPanelAdapter implements OmniPanelAdapter {
  readonly name = 'none';
  readonly connected = false;

  async connect(): Promise<void> {
    // Nothing to connect to.
  }
}

/**
 * Registry of available adapters.
 *
 * Only one adapter is active at a time. Adding OmniPanel Private later
 * means registering an implementation here and nothing else changes.
 */
export class IntegrationRegistry {
  private adapter: OmniPanelAdapter = new NoopOmniPanelAdapter();

  /** Registers and activates an adapter. */
  async use(adapter: OmniPanelAdapter): Promise<void> {
    try {
      await adapter.connect();
      this.adapter = adapter;
      console.log(`[kingdactyl] Integration activated: ${adapter.name}`);
    } catch (error) {
      console.error(
        `[kingdactyl] Integration ${adapter.name} failed to connect and was disabled:`,
        error,
      );
      this.adapter = new NoopOmniPanelAdapter();
    }
  }

  get active(): OmniPanelAdapter {
    return this.adapter;
  }

  async shutdown(): Promise<void> {
    await this.adapter.disconnect?.().catch(() => undefined);
  }
}

/**
 * The payload OmniPanel Private would publish about the server.
 *
 * This is the wire format for the optional integration. It is declared
 * here so both sides agree, even though the OmniPanel side is not part
 * of this repository yet.
 */
export interface OmniPanelServerSnapshot {
  status: ServerStatus;
  /** OmniPanel's own view of the player list. */
  players: OmniPanelPlayer[];
  /** OmniPanel's metrics, when it collects more detail than KingDactyl. */
  metrics?: {
    tps?: [number, number, number];
    mspt?: number;
    cpuPercent?: number;
    memoryBytes?: number;
  };
}

export interface OmniPanelPlayer {
  name: string;
  uuid: string | null;
  /** Playtime in seconds. */
  playtime?: number;
  /** Economy balance, when OmniPanel tracks one. */
  balance?: number;
  /** Rank or permission group. */
  group?: string;
  /** First and last login. */
  firstSeen?: string | null;
  lastSeen?: string | null;
}
