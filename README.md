# ActivityPub Static

[![Build status](https://github.com/rubensworks/activitypub-static/workflows/CI/badge.svg)](https://github.com/rubensworks/activitypub-static/actions?query=workflow%3ACI)
[![Coverage Status](https://coveralls.io/repos/github/rubensworks/activitypub-static/badge.svg?branch=master)](https://coveralls.io/github/rubensworks/activitypub-static?branch=master)
[![npm version](https://badge.fury.io/js/activitypub-static.svg)](https://www.npmjs.com/package/activitypub-static)

Publish a fediverse profile as static files on your own web server.

You write posts as Markdown files, and this tool turns them into the [ActivityPub](https://www.w3.org/TR/activitypub/) documents
that Mastodon and other fediverse servers read, plus HTML pages for browsers at the same URLs.
No process runs on your server: nginx serves the files.

People on any fediverse server can then find your handle, such as `@alice@example.org`,
see your profile and pinned posts, and open, boost and reply to your posts by their URL.
Clients that read the fediverse themselves, such as [Traversodon](https://rubensworks.github.io/comunica-mastodon-prototype/),
can read your profile and posts directly from your server, together with the accounts you follow.

**This is a read-only first version.**
Other servers can read your profile, but nothing is delivered to them:

* A follow stays pending, so your posts show up in nobody's home timeline.
  Profiles are marked as approving followers manually, so Mastodon shows this as a follow request.
* You do not learn about replies, likes or boosts.
* Mentions do not notify anyone.
* About a quarter of servers refuse to be read without a signed request, so you cannot follow their accounts from a reading client.

Accepting followers and delivering posts to them is planned next.

## Installation

```bash
$ npm install -g activitypub-static
```
or
```bash
$ yarn global add activitypub-static
```

This requires Node.js 22.12 or newer.

## Usage

### 1. Create a site directory

```
my-site/
  config.yml
  actors/
    alice/
      profile.yml
      media/
        avatar.png
      posts/
        2027-01-01-hello.md
```

`config.yml` defines where your files are served:
```yaml
# The domain in your handle, as in @alice@example.org.
domain: example.org
# Where the files are served. Other servers store these URLs, so never change them.
baseUrl: https://www.example.org/ap/
# Optional: the language of your posts.
language: en
```

The optional fields are `html` (default `true`) to generate HTML pages, and `pageSize` (default `20`) for the number of posts per outbox page.

The base URL must not redirect, as servers require documents to be served at their own URL.
The domain of your handle may differ from the host of the base URL.

Each directory in `actors/` is an account, and its name is the username.
`profile.yml` describes it, and all its fields are optional:
```yaml
name: Alice
summary: |
  Writes about #LinkedData and the fediverse.
# Files in the media directory of the actor, or URLs.
icon: avatar.png
image: header.jpg
joined: 2027-01-01
fields:
  - name: Website
    value: https://www.example.org/
# Handles or actor URLs.
following:
  - '@bob@mastodon.example'
alsoKnownAs: []
discoverable: true
indexable: true
manuallyApprovesFollowers: true
language: en
```

### 2. Write posts

Create a post that is published now:
```bash
$ activitypub-static new alice "Hello fediverse!"
actors/alice/posts/2027-01-01-hello-fediverse.md
```

A post is a Markdown file with front matter, and its file name becomes part of its URL:
```markdown
---
published: 2027-01-01T12:00:00Z
---
Hello #fediverse! Mentions such as @bob@mastodon.example are linked.
```

Single line breaks are kept, like on Mastodon.
The front matter can also contain:

| Field | Meaning |
| --- | --- |
| `updated` | When the post was last edited. |
| `summary` | A content warning, behind which the post is hidden. |
| `sensitive` | `true` to hide attachments behind a warning. |
| `visibility` | `public` (default), or `unlisted` to keep it out of public timelines. |
| `inReplyTo` | The URL of the post this one replies to. |
| `pinned` | `true` to show the post at the top of your profile. |
| `language` | The language of the post. |
| `attachments` | A list of `file` (in the media directory, or a URL) and `alt` text. |

### 3. Build

```bash
$ activitypub-static build my-site --out dist
@alice@example.org: 1 post
Wrote 14 files to dist
```

The first build looks up the handles you follow and mention with WebFinger,
and keeps them in `handles.json` in the site directory.
Later builds reuse them, and `--offline` fails instead of looking up new handles.

The build replaces the output directory, but refuses to replace a directory that it did not build.

### 4. Serve with nginx

Copy the build to your server, into a directory that nginx can read:
```bash
$ rsync -a --delete dist/ server:/var/www/activitypub-static/
```

Print the nginx configuration for it:
```bash
$ activitypub-static nginx my-site --root /var/www/activitypub-static
```

It has three parts:
1. Two `map` blocks for the `http` block, such as in `/etc/nginx/conf.d/activitypub-static.conf`.
2. A WebFinger location for the server block of the host of your base URL.
   If the domain of your handle is another host that redirects there, such as `example.org` to `www.example.org`,
   add `add_header Access-Control-Allow-Origin "*" always;` to the server block of that domain,
   as browser clients cannot follow the redirect otherwise.
   If it does not redirect, add the WebFinger location there too.
3. A location for your files, in the server block of the host of your base URL.

It serves JSON documents as `application/activity+json`, which Mastodon requires,
and HTML pages to browsers at the same URLs.
It allows cross-origin requests, so that browser clients can read your files,
and answers deliveries to inboxes with `405`, so servers do not retry them.

Reload nginx with `nginx -t && systemctl reload nginx`.
Regenerate the configuration when you add an actor.

### 5. Check

Check your deployment the way Mastodon and browser clients read it:
```bash
$ activitypub-static check @alice@example.org
✓ WebFinger: @alice@example.org is https://www.example.org/ap/alice
✓ Actor: Person Alice
...
```

Then search for your handle on a fediverse server.
Servers cache profiles, so a mistake can take a while to go away: it is safest to try a test account first.

To have Mastodon verify the links in your profile fields, link back from those pages with `rel="me"`:
```html
<link rel="me" href="https://www.example.org/ap/alice">
```

## Development

```bash
$ yarn install
$ yarn run build
$ yarn run test
$ yarn run test-nginx
```

`test-nginx` serves the example site with the generated configuration and a real nginx, which must be on the `PATH`,
and checks the responses. If Playwright is installed, it also checks cross-origin reads from Chromium.

## Contributing

AI-assisted contributions are welcome, but they must be motivated by the need of a real human.
Contributions from AI bots that scan issue trackers and make PRs just to increase their contribution count are not allowed.
That is because it's easier for us maintainers to generate a PR with AI and review it,
than it is to review an AI-generated PR by someone else.

## License
This software is written by [Ruben Taelman](http://rubensworks.net/).

This code is released under the [MIT license](http://opensource.org/licenses/MIT).
