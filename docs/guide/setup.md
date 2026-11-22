# Set up a deployment

collima runs entirely in your own Cloudflare account. Each deployment is its own copy of this
repository.

## 1. Deploy

Press the **Deploy to Cloudflare** button in the [README](../../README.md). D1 and R2 are created for
you. You will be asked for these values:

| Name                                        | Required | What it is                                                                                                                                        |
| ------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` |          | "Sign in with GitHub". Can be left empty and set in step 2                                                                                        |
| `GITHUB_TOKEN`                              |          | Turns on commit statuses and pull request comments. A token with `Commit statuses: write` and `Pull requests: write` on the repositories you test |

Browser Rendering works on Workers Free, but only for 10 minutes a day. Use Workers Paid for anything
but a small Storybook.

## 2. Choose how people sign in

There is no shared password: people sign in with their GitHub account or through Cloudflare Access,
and nobody can sign in until one of the two is set up. See [Authentication](authentication.md). For a
team on GitHub:

1. Create a [GitHub OAuth App](https://github.com/settings/developers) whose callback URL is
   `https://<your deployment>/auth/github/callback`.
2. Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` as secrets of the Worker.
3. Set the variable `GITHUB_ALLOWED_ORGS` to your organization (or `GITHUB_ALLOWED_USERS` to a list of
   accounts).

Next, [create a project](projects.md).

## Updating a deployment

The Deploy button is only for the first deployment. Pressing it again creates a second Worker and an
empty database.

Fixes are committed to this repository's `main`. A deployment built with `pnpm deploy` records the
template commit it contains. When this repository's `main` moves on, the deployment shows a notice. It
does not show one when the template repository cannot be read, or when the deployment's history does
not contain the template.

To take the fixes, add this repository once and merge it. Pushing deploys the same Worker, and the
deploy command applies new D1 migrations. Keep this deployment's Worker name, database id and bucket
name in `wrangler.jsonc`.

```sh
git remote add upstream https://github.com/nissy-dev/collima.git
git fetch upstream
git merge upstream/main
git push
```
