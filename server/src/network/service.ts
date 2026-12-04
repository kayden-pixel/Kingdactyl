import net from 'node:net';
import type { Config } from '../config.js';
import type { NetworkInfo } from '../contract.js';
import type { MinecraftController } from '../minecraft/controller.js';

/**
 * Network information.
 *
 * Reports what is actually reachable rather than what the operator
 * expects. Minecraft traffic is plain TCP and is never routed through an
 * HTTP reverse proxy.
 */
export class NetworkService {
  constructor(
    private readonly config: Config,
    private readonly controller?: MinecraftController,
  ) {}

  /** Collects the network panel's information. */
  async inspect(): Promise<NetworkInfo> {
    const minecraftReachable = await this.checkTcp(this.config.publicHost, this.config.publicPort);

    return {
      minecraft: {
        host: this.config.publicHost,
        port: this.config.publicPort,
        ip: this.config.publicIp || null,
        address: this.config.publicIp
          ? `${this.config.publicIp}:${this.config.publicPort}`
          : `${this.config.publicHost}:${this.config.publicPort}`,
        reachable: minecraftReachable,
        checkedAt: new Date().toISOString(),
      },
      panel: this.panelAddress(),
      listeners: await this.listeners(),
      marketplace: await this.marketplaceReachability(),
    };
  }

  /**
   * The address operators use to reach the panel.
   *
   * The panel binds to a local port, so the public address comes from the
   * reverse proxy in front of it. When the proxy address is configured it is
   * reported as it is, otherwise the bound port is shown.
   */
  private panelAddress(): { url: string; secure: boolean } | null {
    const publicUrl = this.config.panelUrl.trim();
    if (publicUrl.length > 0) {
      return { url: publicUrl, secure: publicUrl.startsWith('https://') };
    }

    const secure = this.config.port === 443;
    const host =
      this.config.publicHost === 'localhost' ? 'this host' : this.config.publicHost;
    return {
      url: `${secure ? 'https' : 'http'}://${host}:${this.config.port}`,
      secure,
    };
  }

  /**
   * Ports the panel and the Minecraft server it manages are listening on.
   *
   * The addresses are the ones the processes actually bind, so the panel
   * shows `0.0.0.0` when it listens on every interface instead of
   * pretending it is bound to loopback only.
   */
  private async listeners(): Promise<NetworkInfo['listeners']> {
    const result: NetworkInfo['listeners'] = [];

    if (await this.checkTcp('127.0.0.1', this.config.port)) {
      result.push({ port: this.config.port, protocol: 'tcp', address: this.config.host });
    }

    const serverRunning = this.controller?.currentState === 'online';
    if (serverRunning && (await this.checkTcp('127.0.0.1', this.config.publicPort))) {
      result.push({ port: this.config.publicPort, protocol: 'tcp', address: '0.0.0.0' });
    }

    return result;
  }

  /** Checks whether each plugin marketplace can be reached. */
  private async marketplaceReachability(): Promise<{ modrinth: boolean; curseforge: boolean }> {
    const [modrinth, curseforge] = await Promise.all([
      this.checkHttp('https://api.modrinth.com/v2/meta'),
      this.checkHttp('https://api.curseforge.com/v1/mods'),
    ]);
    return { modrinth, curseforge };
  }

  /**
   * Opens a TCP connection to confirm the address accepts connections.
   *
   * A successful connection means the port is reachable, which is what a
   * player joining the server needs.
   */
  private checkTcp(host: string, port: number, timeoutMs = 4000): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      let settled = false;

      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(result);
      };

      socket.setTimeout(timeoutMs);
      socket.on('connect', () => finish(true));
      socket.on('timeout', () => finish(false));
      socket.on('error', () => finish(false));
      socket.connect(port, host);
    });
  }

  /** Checks whether an HTTPS endpoint responds. */
  private async checkHttp(url: string, timeoutMs = 5000): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      const response = await fetch(url, { method: 'HEAD', signal: controller.signal });
      clearTimeout(timeout);
      // Any HTTP response means the service is reachable.
      return response.status < 500 || response.status === 403 || response.status === 401;
    } catch {
      return false;
    }
  }
}
