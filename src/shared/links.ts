/** Where the app points people. Change these once the real pages exist. */
export const GITHUB_REPO = 'editors-cat/editors-cat'; // owner/name: releases are checked here
export const SITE = 'https://editorscat.com';
export const LINKS = {
  site: SITE,
  donate: `${SITE}/donate`, // the site redirects these, so the targets can change without a new build
  donateMonthly: `${SITE}/donate/monthly`,
  github: `https://github.com/${GITHUB_REPO}`,
  community: `https://github.com/${GITHUB_REPO}/discussions`,
  support: `https://github.com/${GITHUB_REPO}/issues`,
  bug: `https://github.com/${GITHUB_REPO}/issues/new`,
  releases: `https://github.com/${GITHUB_REPO}/releases/latest`,
};

/**
 * A new GitHub issue with the app version and system filled in (nothing personal: no paths, no names).
 * The person writes what happened and sends it themselves.
 */
export function bugReportUrl(version: string, platform: string) {
  const os = ({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' } as Record<string, string>)[platform] ?? platform;
  const body = [
    '**What happened**',
    '',
    '',
    '**What you expected**',
    '',
    '',
    '**Steps to get there**',
    '1. ',
    '2. ',
    '3. ',
    '',
    '---',
    `Editor's Cat v${version} · ${os}`,
  ].join('\n');
  return `${LINKS.bug}?labels=bug&title=${encodeURIComponent('Bug: ')}&body=${encodeURIComponent(body)}`;
}
