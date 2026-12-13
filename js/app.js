import { subscribe, getState, updateSettings, getRoundsList, importRounds, markExported, getPracticesList, importPractices, migrateLegacyPhotos, getBackupStatus } from './state.js';
import { renderHome } from './view-home.js';
import { renderSchedule, bindScheduleModalChrome } from './view-schedule.js';
import { renderScore } from './view-score.js';
import { renderStats } from './view-stats.js';
import { renderPractice } from './view-practice.js';
import { openModal, closeModal, toast, confirmAction } from './components.js';
import { geocodeLocation } from './weather.js';
import { escapeHtml, getLocalStorageUsageBytes, blobToDataUrl, dataUrlToBlob, uid, formatDateKr, dateToStr } from './utils.js';
import { getPhoto, putPhoto, getAllPhotoIds, estimateStorage } from './photo-store.js';

const SUN_PATH = `<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>`;
const MOON_PATH = `<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>`;

let currentTab = 'home';

const views = {
  home: document.getElementById('view-home'),
  schedule: document.getElementById('view-schedule'),
  score: document.getElementById('view-score'),
  stats: document.getElementById('view-stats'),
  practice: document.getElementById('view-practice'),
};

function goToTab(tab) {
  currentTab = tab;
  Object.entries(views).forEach(([name, el]) => {
    el.classList.toggle('active', name === tab);
  });
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  renderCurrentView();
}

function renderCurrentView() {
  if (currentTab === 'home') renderHome(views.home, { goToTab });
  else if (currentTab === 'schedule') renderSchedule(views.schedule);
  else if (currentTab === 'score') renderScore(views.score);
  else if (currentTab === 'stats') renderStats(views.stats);
  else if (currentTab === 'practice') renderPractice(views.practice);
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const icon = document.getElementById('theme-icon');
  icon.innerHTML = theme === 'dark' ? SUN_PATH : MOON_PATH;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', theme === 'dark' ? '#141A24' : '#2DC96E');
}

function setupTabBar() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => goToTab(btn.dataset.tab));
  });
}

function setupThemeToggle() {
  applyTheme(getState().settings.theme);
  document.getElementById('theme-toggle-btn').addEventListener('click', () => {
    const current = getState().settings.theme;
    const next = current === 'dark' ? 'light' : 'dark';
    updateSettings({ theme: next });
    applyTheme(next);
  });
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  return `${Math.round(bytes / 1024)}KB`;
}

function renderStorageGauge({ usage, quota, label }) {
  const pct = quota ? Math.min(100, Math.round((usage / quota) * 100)) : 0;
  const barColor = pct >= 90 ? 'var(--danger)' : pct >= 70 ? '#E8A33D' : 'var(--primary)';
  return `
    <div style="margin-top:8px;">
      <div style="display:flex; justify-content:space-between; gap:8px; font-size:12px; color:var(--text-secondary); font-weight:600;">
        <span>${label}</span>
        <span>${formatBytes(usage)} / ${formatBytes(quota)}</span>
      </div>
      <div style="margin-top:6px; height:6px; border-radius:3px; background:var(--border); overflow:hidden;">
        <div style="width:${pct}%; height:100%; background:${barColor};"></div>
      </div>
      ${pct >= 70 ? `<div class="desc" style="margin-top:6px; color:${barColor};">저장공간이 얼마 남지 않았어요. 사진이 있는 오래된 라운드를 정리하거나 데이터를 내보낸 후 삭제해주세요.</div>` : ''}
    </div>`;
}

/**
 * Breakdown line under the gauge: how much of the fixed 5MB localStorage
 * budget the records still take, and how many photos are actually in
 * IndexedDB versus how many the records expect. A mismatch between those
 * two counts is the quickest way to spot photos that never made it across.
 */
async function renderStorageBreakdown() {
  const recordBytes = getLocalStorageUsageBytes();
  const expected = getRoundsList().filter((r) => r.hasPhoto || r.photo).length;
  let stored = null;
  try {
    stored = (await getAllPhotoIds()).length;
  } catch (e) {
    console.error('photo count failed', e);
  }

  const parts = [`기록 데이터 ${formatBytes(recordBytes)} / 5MB`];
  if (stored === null) parts.push(`사진 ${expected}장`);
  else parts.push(`사진 ${stored}장`);

  const mismatch = stored !== null && stored < expected;
  return `
    <div class="desc" style="margin-top:6px;">${parts.join(' · ')}</div>
    ${mismatch ? `<div class="desc" style="margin-top:4px; color:var(--danger);">기록상 사진은 ${expected}장인데 ${stored}장만 남아 있어요. 저장공간이 가득 찼던 동안 저장되지 못한 사진이 있는 것으로 보입니다.</div>` : ''}`;
}

/**
 * Fills in the storage gauge once navigator.storage.estimate() resolves.
 * That figure covers IndexedDB (where photos now live) plus the cached app
 * shell; if the browser doesn't expose it we fall back to measuring
 * localStorage against Safari's fixed 5MB ceiling.
 */
async function fillStorageUsage(container) {
  const el = container.querySelector('#storage-usage');
  if (!el) return;
  const estimate = await estimateStorage();
  const gauge = estimate
    ? renderStorageGauge({ usage: estimate.usage, quota: estimate.quota, label: '저장공간 사용량 (사진 포함)' })
    : renderStorageGauge({
      usage: getLocalStorageUsageBytes(),
      quota: 5 * 1024 * 1024,
      label: '브라우저 저장공간 사용량 (추정)',
    });
  el.innerHTML = gauge + await renderStorageBreakdown();
}

/* ---------- Backup files ---------- */

const BACKUP_INTERVAL_OPTIONS = [
  [0, '기록이 바뀔 때마다'],
  [1, '매일'],
  [3, '3일마다'],
  [7, '매주 (권장)'],
  [14, '2주마다'],
  [30, '매월'],
];

/** Collects everything worth keeping, with photos pulled back out of
 *  IndexedDB as base64 so the file stands on its own. */
async function buildBackupBlob() {
  const rounds = await Promise.all(getRoundsList().map(async (round) => {
    if (round.photo || !round.hasPhoto) return round;
    try {
      const photoBlob = await getPhoto(round.id);
      if (!photoBlob) return round;
      return { ...round, photo: await blobToDataUrl(photoBlob) };
    } catch (e) {
      console.error('photo export failed', round.id, e);
      return round;
    }
  }));
  const backup = { rounds, practices: getPracticesList() };
  return new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
}

function backupFileName() {
  return `haksu-golf-backup-${dateToStr(new Date())}.json`;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** iOS can hand a file straight to the share sheet, which is the only way to
 *  drop it into 파일 앱 / iCloud Drive from a standalone PWA. */
function canShareFiles() {
  try {
    const probe = new File(['{}'], 'probe.json', { type: 'application/json' });
    return !!navigator.canShare && navigator.canShare({ files: [probe] });
  } catch (e) {
    return false;
  }
}

/** Returns false when the user dismissed the share sheet, so the caller can
 *  stay quiet instead of claiming a backup that never happened. */
async function exportBackup(viaShare) {
  const blob = await buildBackupBlob();
  const filename = backupFileName();
  if (viaShare) {
    const file = new File([blob], filename, { type: 'application/json' });
    try {
      await navigator.share({ files: [file], title: '학수의 Golf 백업' });
    } catch (e) {
      if (e.name === 'AbortError') return false;
      throw e;
    }
  } else {
    downloadBlob(blob, filename);
  }
  markExported();
  return true;
}

function backupStatusHtml() {
  const s = getBackupStatus();
  const last = s.lastExportAt
    ? formatDateKr(dateToStr(new Date(s.lastExportAt)))
    : '없음';
  const state = !s.lastExportAt
    ? '<span class="warn">아직 백업한 적이 없어요</span>'
    : s.needsExport
      ? '<span class="warn">백업 이후 변경된 기록이 있어요</span>'
      : '<span class="good">최신 상태로 백업되어 있어요</span>';
  return `<div class="backup-status"><div>마지막 백업: <b>${last}</b></div><div>${state}</div></div>`;
}

function setupSettingsModal() {
  const overlay = document.getElementById('settings-modal-overlay');
  const body = document.getElementById('settings-modal-body');
  const openBtn = document.getElementById('settings-btn');
  const closeBtn = document.getElementById('settings-modal-close');

  function render() {
    const settings = getState().settings;
    body.innerHTML = `
      <div class="settings-row">
        <div>
          <div class="label">Gemini API 키</div>
          <div class="desc">스코어카드 사진 분석 및 연습 팁 요약(gemini-2.5-flash)에 사용됩니다</div>
        </div>
      </div>
      <div class="field" style="margin: 10px 0 16px;">
        <input type="password" id="gemini-key-input" placeholder="AIza..." value="${settings.geminiApiKey || ''}">
      </div>
      <button class="btn btn-primary" id="save-key-btn" style="width:100%;">저장</button>
      <div class="settings-row" style="margin-top:8px;">
        <div>
          <div class="label">날씨 지역</div>
          <div class="desc">홈 탭 다음 라운드 카드에 표시할 날씨 조회 지역입니다</div>
        </div>
      </div>
      <div class="field-row" style="grid-template-columns: 1fr auto; align-items:end; margin-top:10px;">
        <div class="field">
          <input type="text" id="weather-location-input" placeholder="예: 서울, 포천" value="${escapeHtml(settings.weatherLocation?.name || '')}">
        </div>
        <button class="btn btn-secondary" id="save-location-btn" style="flex:0 0 auto;">저장</button>
      </div>

      <div class="settings-row" style="margin-top:16px;">
        <div>
          <div class="label">데이터 위치</div>
          <div class="desc">모든 기록은 이 기기의 브라우저에만 저장됩니다 (오프라인 사용 가능)</div>
        </div>
      </div>
      <div id="storage-usage"></div>

      <div class="settings-row" style="margin-top:4px; border-bottom:none; padding-bottom:0;">
        <div>
          <div class="label">백업</div>
          <div class="desc">기록을 JSON 파일로 저장해두면 기기를 바꾸거나 데이터가 지워져도 복구할 수 있습니다</div>
        </div>
      </div>
      ${backupStatusHtml()}
      <div class="field" style="margin-top:12px;">
        <label>백업 알림 주기</label>
        <select id="set-backup-interval">
          ${BACKUP_INTERVAL_OPTIONS.map(([v, l]) => `<option value="${v}"${Number(settings.backupIntervalDays ?? 7) === v ? ' selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
      <div class="desc" style="margin-top:6px;">주기가 지나도록 백업하지 않으면 홈 화면에 "백업이 필요해요" 알림이 표시됩니다. 저장한 파일은 iCloud 드라이브 등에 보관하세요.</div>
      <div class="btn-row" style="margin-top:12px;">
        <button class="btn btn-primary" id="export-data-btn">백업 파일 저장</button>
        ${canShareFiles() ? '<button class="btn btn-secondary" id="share-data-btn">공유로 보내기</button>' : ''}
      </div>
      <div class="btn-row" style="margin-top:8px;">
        <button class="btn btn-secondary" id="import-data-btn">백업 불러오기</button>
      </div>
      <input type="file" accept="application/json" id="import-file-input" class="hidden">
    `;
    body.querySelector('#save-key-btn').addEventListener('click', () => {
      const key = body.querySelector('#gemini-key-input').value.trim();
      updateSettings({ geminiApiKey: key });
      toast('API 키가 저장되었습니다.');
      closeModal(overlay);
    });

    const saveLocationBtn = body.querySelector('#save-location-btn');
    saveLocationBtn.addEventListener('click', async () => {
      const query = body.querySelector('#weather-location-input').value.trim();
      if (!query) return;
      saveLocationBtn.disabled = true;
      try {
        const loc = await geocodeLocation(query);
        updateSettings({ weatherLocation: loc });
        toast(`날씨 지역이 "${loc.name}"(으)로 저장되었습니다.`);
      } catch (e) {
        console.error(e);
        toast(e.message || '지역을 찾지 못했습니다.', 3200);
      } finally {
        saveLocationBtn.disabled = false;
      }
    });

    body.querySelector('#set-backup-interval').addEventListener('change', (e) => {
      updateSettings({ backupIntervalDays: Number(e.target.value) });
      toast('백업 알림 주기가 변경되었습니다.');
    });

    const runExport = async (btn, viaShare) => {
      btn.disabled = true;
      try {
        if (await exportBackup(viaShare)) {
          toast('백업 파일을 저장했습니다.');
          render(); // refresh the "마지막 백업" line
          fillStorageUsage(body);
        }
      } catch (e) {
        console.error(e);
        toast('백업에 실패했습니다.', 3200);
      } finally {
        btn.disabled = false;
      }
    };
    body.querySelector('#export-data-btn').addEventListener('click', (e) => runExport(e.currentTarget, false));
    body.querySelector('#share-data-btn')?.addEventListener('click', (e) => runExport(e.currentTarget, true));

    const importInput = body.querySelector('#import-file-input');
    body.querySelector('#import-data-btn').addEventListener('click', () => importInput.click());
    importInput.addEventListener('change', async () => {
      const file = importInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        const merge = confirmAction(
          '기존 기록과 날짜가 겹치지 않는 항목만 추가합니다.\n계속할까요?'
        );
        if (!merge) return;
        const rawRounds = Array.isArray(data) ? data : (data.rounds || []);
        const practices = Array.isArray(data) ? [] : (data.practices || []);

        // Give every incoming round its final id up front, then strip base64
        // photos out of the payload before it reaches localStorage — they go
        // to IndexedDB, keyed by that same id.
        const photosById = new Map();
        const rounds = rawRounds.map((r) => {
          const withId = { ...r, id: r.id || uid() };
          if (typeof withId.photo === 'string' && withId.photo.startsWith('data:')) {
            photosById.set(withId.id, withId.photo);
            delete withId.photo;
            withId.hasPhoto = true;
          }
          return withId;
        });

        const { added, skipped, addedRounds } = importRounds(rounds, 'merge');
        await Promise.all(addedRounds.map(async (stored) => {
          const dataUrl = photosById.get(stored.id);
          if (!dataUrl) return;
          try {
            await putPhoto(stored.id, dataUrlToBlob(dataUrl));
          } catch (e) {
            console.error('photo import failed', stored.id, e);
          }
        }));

        const practiceResult = importPractices(practices);
        const totalAdded = added + practiceResult.added;
        const totalSkipped = skipped + practiceResult.skipped;
        toast(`${totalAdded}건 추가됨${totalSkipped ? `, ${totalSkipped}건 중복으로 건너뜀` : ''}`, 3200);
        closeModal(overlay);
      } catch (e) {
        console.error(e);
        toast(e.message || '가져오기에 실패했습니다. 파일 형식을 확인해주세요.', 4500);
      } finally {
        importInput.value = '';
      }
    });
  }

  openBtn.addEventListener('click', () => {
    render();
    fillStorageUsage(body);
    openModal(overlay);
  });
  closeBtn.addEventListener('click', () => closeModal(overlay));
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal(overlay);
  });
}

function setupServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./service-worker.js').catch((err) => {
        console.error('Service worker registration failed', err);
      });
    });
  }
}

function init() {
  setupTabBar();
  setupThemeToggle();
  bindScheduleModalChrome();
  setupSettingsModal();
  setupServiceWorker();
  subscribe(() => renderCurrentView());
  goToTab('home');

  // Move any base64 photos still sitting in localStorage over to IndexedDB.
  // Runs after the first render so startup isn't blocked; the store notifies
  // subscribers when it's done, which repaints the affected views.
  migrateLegacyPhotos()
    .then((count) => {
      if (count) console.info(`${count} photo(s) moved from localStorage to IndexedDB`);
    })
    .catch((e) => console.error('photo migration failed', e));
}

init();
