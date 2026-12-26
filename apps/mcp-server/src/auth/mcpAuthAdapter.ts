import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Clock } from './clock.js';
import type { SessionManager, SignInRequiredResult } from './sessionManager.js';

export interface ToolAuthExtra {
  readonly authInfo?: AuthInfo;
}

export interface TokenResolvedResult {
  readonly ok: true;
  readonly accessToken: string;
}

export interface TokenUnavailableResult {
  readonly ok: false;
  readonly response: CallToolResult;
}

export type ResolveTokenResult = TokenResolvedResult | TokenUnavailableResult;

/**
 * Abstracts authentication differences between local `stdio` mode and hosted
 * Streamable HTTP mode so the MCP tool server stays transport-agnostic.
 */
export interface McpAuthAdapter {
  /** Registers transport-appropriate auth tools (e.g. auth_status, sign_in). */
  registerTools(server: McpServer): void;

  /** Resolves an access token for a tool call, or returns an early tool response. */
  resolveToken(extra: ToolAuthExtra): Promise<ResolveTokenResult>;

  /** Handles an HTTP 401 Unauthorized response from Photos Drive Web API. */
  handleUnauthorized(): Promise<CallToolResult>;

  /** Handles an HTTP 403 Forbidden response from Photos Drive Web API. */
  handleForbidden(message: string): CallToolResult;
}

/**
 * Local `stdio` auth adapter backed by an in-memory SessionManager and browser
 * loopback PKCE Google Sign-In.
 */
export class LocalMcpAuthAdapter implements McpAuthAdapter {
  private readonly sessionManager: SessionManager;

  constructor(sessionManager: SessionManager) {
    this.sessionManager = sessionManager;
  }

  registerTools(server: McpServer): void {
    server.registerTool(
      'sign_in',
      {
        title: 'Sign in to Photos Drive',
        description:
          'Starts a secure browser Google Sign-In flow (PKCE) for Photos Drive and returns the sign-in URL immediately without blocking.',
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
          openWorldHint: true
        }
      },
      async () => {
        const result = await this.sessionManager.beginSignIn();
        if (result.status === 'already_signed_in') {
          return textResult(
            `Already signed in to Photos Drive (session expires at ${result.expiresAt}, ~${Math.ceil(result.remainingSeconds / 60)} min remaining).`
          );
        }
        return this.formatSignInPrompt(result, 'Google Sign-In started.');
      }
    );

    server.registerTool(
      'auth_status',
      {
        title: 'Check Photos Drive auth status',
        description:
          'Checks whether you are currently signed in to Photos Drive and how much time remains before automatic sign-out.',
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      async () => jsonResult(this.sessionManager.getStatus())
    );

    server.registerTool(
      'sign_out',
      {
        title: 'Sign out of Photos Drive',
        description:
          'Immediately clears your in-memory Photos Drive session and cancels any pending sign-in.',
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      async () => {
        this.sessionManager.signOut();
        return textResult('Signed out of Photos Drive.');
      }
    );
  }

  async resolveToken(): Promise<ResolveTokenResult> {
    const token = this.sessionManager.getAccessToken();
    if (token) {
      return { ok: true, accessToken: token };
    }

    const signIn = await this.sessionManager.beginSignIn();
    if (signIn.status === 'sign_in_required') {
      return {
        ok: false,
        response: this.formatSignInPrompt(
          signIn,
          'Sign-in to Photos Drive is required before running this request.'
        )
      };
    }

    return { ok: true, accessToken: this.sessionManager.getAccessToken()! };
  }

  async handleUnauthorized(): Promise<CallToolResult> {
    this.sessionManager.clearSession();
    const signIn = await this.sessionManager.beginSignIn();
    if (signIn.status === 'sign_in_required') {
      return this.formatSignInPrompt(
        signIn,
        'Your Photos Drive session has expired and you have been signed out.'
      );
    }

    return errorResult(
      'Your Photos Drive session has expired. Please sign in again.'
    );
  }

  handleForbidden(message: string): CallToolResult {
    this.sessionManager.clearSession();
    return errorResult(
      `${message}. Your session was cleared; sign in with an authorized Google account.`
    );
  }

  private formatSignInPrompt(
    result: SignInRequiredResult,
    prefix: string
  ): CallToolResult {
    const lines = [prefix];
    if (result.browserOpened) {
      lines.push(
        'A browser window was opened for Google Sign-In. If it did not appear, open this link:'
      );
    } else {
      lines.push('Open this link in your browser to sign in with Google:');
    }
    lines.push(result.authorizeUrl);
    lines.push(
      'After completing sign-in in your browser, retry your request. Your session stays in memory only and expires automatically.'
    );

    const lastError = this.sessionManager.getLastLoginError();
    if (lastError) {
      lines.push(`Previous sign-in attempt note: ${lastError}`);
    }

    return textResult(lines.join('\n\n'));
  }
}

/**
 * Hosted Streamable HTTP auth adapter that reads the caller's verified
 * per-request Bearer JWT from `extra.authInfo` with zero shared session state.
 */
export class HostedMcpAuthAdapter implements McpAuthAdapter {
  private readonly apiUrl: string;
  private readonly clock: Clock;

  constructor(apiUrl: string, clock: Clock) {
    this.apiUrl = apiUrl;
    this.clock = clock;
  }

  registerTools(server: McpServer): void {
    server.registerTool(
      'auth_status',
      {
        title: 'Check Photos Drive auth status',
        description:
          'Checks whether you are currently signed in to Photos Drive and how much time remains before automatic sign-out.',
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      async (extra) => {
        const authInfo = extra.authInfo;
        if (!authInfo?.token) {
          return jsonResult({ signedIn: false, apiUrl: this.apiUrl });
        }

        const expiresAtMs = authInfo.expiresAt
          ? authInfo.expiresAt * 1000
          : undefined;
        return jsonResult({
          signedIn: true,
          apiUrl: this.apiUrl,
          expiresAt: expiresAtMs
            ? new Date(expiresAtMs).toISOString()
            : undefined,
          remainingSeconds: expiresAtMs
            ? Math.max(0, Math.floor((expiresAtMs - this.clock.now()) / 1000))
            : undefined
        });
      }
    );
  }

  async resolveToken(extra: ToolAuthExtra): Promise<ResolveTokenResult> {
    const token = extra.authInfo?.token;
    if (!token) {
      return {
        ok: false,
        response: errorResult(
          'Authentication required. Please sign in to Photos Drive via OAuth.'
        )
      };
    }

    return { ok: true, accessToken: token };
  }

  async handleUnauthorized(): Promise<CallToolResult> {
    return errorResult(
      'Your Photos Drive session has expired. Please sign in again.'
    );
  }

  handleForbidden(message: string): CallToolResult {
    return errorResult(
      `${message}. Sign in with an authorized Google account.`
    );
  }
}

function textResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] };
}

function jsonResult(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}
