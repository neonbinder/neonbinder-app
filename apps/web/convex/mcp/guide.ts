/**
 * The guide the MCP serves (NEO-928): how an agent should judge the answers it
 * is asked for. It is sent as the server's `instructions` on `initialize` and
 * again by the `guide` tool, so a client that ignores instructions can still
 * read it. It lives in the repo so it changes by pull request.
 *
 * PLACEHOLDER for the spike: the real guide arrives with the question and
 * answer tools it describes.
 */
export const MCP_GUIDE = `NeonBinder set-building guide (placeholder).

You help an admin finish building trading-card sets. NeonBinder owns the card
data; you suggest, the catalogue stays the record.

- Start with sets_to_build to see which sets still need work.
- Always answer with a name, never a guess. When the data does not say, leave it
  for the admin.
- Preview any large change before you make it.
`;
