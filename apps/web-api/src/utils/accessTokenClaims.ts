/** The issuer of all JWTs minted by the web api. */
export const ACCESS_TOKEN_ISSUER = 'Photos-Drive-WebApi';

/** The audience of access tokens minted for the Web UI. */
export const WEB_UI_ACCESS_TOKEN_AUDIENCE = 'Photos-Drive-WebUI';

/** The audience of access tokens minted for the MCP server / CLI. */
export const MCP_ACCESS_TOKEN_AUDIENCE = 'Photos-Drive-Mcp';

/** The audiences that are allowed to call protected API endpoints. */
export const ALLOWED_ACCESS_TOKEN_AUDIENCES = [
  WEB_UI_ACCESS_TOKEN_AUDIENCE,
  MCP_ACCESS_TOKEN_AUDIENCE
];
