import { allTimelineData } from './timelines';
import { api, getState, patchMedia, subscribe } from './store';

/**
 * Proxies are made when they are needed: a clip whose proxy is missing ('later': after a cleanup,
 * or a project opened on a fresh cache) gets one as soon as it is cut into a timeline or opened in
 * the viewer. Clips that only sit in the media bin cost no disk space.
 */

/** media cut into any timeline of the open project */
export function cutIds() {
  const ids = new Set<string>();
  for (const d of allTimelineData(getState().project))
    for (const x of [...d.clips, ...(d.vclips ?? []), ...d.overlays, ...d.audio] as { mediaId?: string }[]) if (x.mediaId) ids.add(x.mediaId);
  return ids;
}
/** this project's media that is in the bin but not cut anywhere */
export const uncutIds = () => {
  const cut = cutIds();
  return getState().project.media.map((m) => m.id).filter((id) => !cut.has(id));
};

let lastProject: unknown = null;
let lastSource: unknown = null;
function check() {
  const s = getState();
  if (s.project === lastProject && s.source === lastSource) return;
  lastProject = s.project;
  lastSource = s.source;
  const waiting = s.project.media.filter((m) => m.proxyState === 'later');
  if (!waiting.length) return;
  const cut = cutIds();
  for (const m of waiting) if (cut.has(m.id) || s.source === m.id) api.makeProxy(m);
}

export function watchProxies() {
  subscribe(check);
  check();
}

/** After proxies were deleted: clips that lost theirs wait for their next use (cut ones are made again right away). */
export async function afterProxyCleanup() {
  const media = getState().project.media.filter((m) => m.proxyState === 'ready' && m.previewPath && m.previewPath !== m.path);
  if (!media.length) return;
  const there = await api.exists(media.map((m) => m.previewPath!));
  media.forEach((m, i) => !there[i] && patchMedia(m.id, { proxyState: 'later', previewPath: undefined }));
  lastProject = null;
  check();
}
