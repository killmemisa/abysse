import { plugins } from '@root/src-tauri/tauri.conf.json'

/**
 * The project's GitHub repository, read from the updater feed
 * (https://github.com/<account>/<repo>/releases/…) so the account is named in
 * one place only; null in a build without that feed.
 */
export const REPOSITORY_URL =
  /^https:\/\/github\.com\/[^/]+\/[^/]+/.exec(
    plugins.updater.endpoints[0] ?? '',
  )?.[0] ?? null

export const UPSTREAM_URL = 'https://github.com/clash-verge-rev/clash-verge-rev'
