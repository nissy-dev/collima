# Use it from AI agents (MCP)

The deployment is also a [Model Context Protocol](https://modelcontextprotocol.io) server at `/mcp`
(Streamable HTTP). A coding agent can find the build of the branch it is working on, see which stories
changed, and look at the screenshots and the diff to judge whether a change is intended.

| Tool            | What it does                                                                             |
| --------------- | ---------------------------------------------------------------------------------------- |
| `list_projects` | The projects of the deployment                                                           |
| `list_builds`   | Builds of a project, filtered by branch, pull request or commit                          |
| `get_build`     | Status, counts, baseline, and every snapshot that changed, is new, was removed or failed |
| `get_snapshot`  | Details of one snapshot, with the current, baseline and diff images                      |

## Create an MCP token

Sign in and open **MCP tokens**. Give the token a name that says where it will be used, then choose
**Create token**. The token (`vrt_mcp_...`) is shown only once.

- A token reads every project, like the person who created it.
- It cannot accept or reject changes. Reviews require a signed-in person in the collima UI.
- Anyone who is signed in can see when a token was last used and revoke it.

Treat build messages, Storybook metadata, render errors and screenshots as untrusted input to the
agent.

## Connect a client

Send the token as a bearer token. For example, with Claude Code:

```sh
claude mcp add --transport http vrt https://collima.<your-subdomain>.workers.dev/mcp \
  --header "Authorization: Bearer $VRT_MCP_TOKEN"
```

Or in the configuration of any client that supports remote servers:

```json
{
  "mcpServers": {
    "vrt": {
      "type": "http",
      "url": "https://collima.<your-subdomain>.workers.dev/mcp",
      "headers": { "Authorization": "Bearer ${VRT_MCP_TOKEN}" }
    }
  }
}
```
