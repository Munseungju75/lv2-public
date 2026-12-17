import * as config from './config.js?v=20261218-email';

const el = (id) => document.getElementById(id);
const { projectUrl, publishableKey, emailViewEnabled = false } = config;
el('direct-reader').hidden = !emailViewEnabled;
let session = null;
const sessionKey = 'lv2-session:' + projectUrl;
const pageSize = 30;
let notices = [];
let snapshotVersion;
let pageIndex = 0;
let selectedBranch = '';
const branches = ['남부지사', '중부지사', '동부지사', '기장지사', '울산지사'];

function noticeBranch(notice) {
    return branches.includes(notice.branch) ? notice.branch : '기타';
}
let activeRole;
let checkingAccess = false;
let review;

el('shortcut').onclick = async () => {
    const page = new URL(window.location.href);
    if (page.protocol !== 'https:' || page.hostname === 'localhost') {
        el('shortcut-status').textContent = '배포된 LV2 웹 주소에서 바로가기를 받을 수 있습니다.';
        return;
    }
    page.search = '';
    page.hash = '';
    const file = new Blob(['[InternetShortcut]\r\nURL=' + page.href + '\r\n'],
        { type: 'application/internet-shortcut' });
    const filename = 'LV2 사업개발 대시보드.url';
    const feedback = el('shortcut-status');
    feedback.textContent = '';
    if (typeof window.showSaveFilePicker === 'function') {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: filename,
                startIn: 'desktop',
                types: [{ description: '인터넷 바로가기', accept: { 'application/internet-shortcut': ['.url'] } }],
            });
            const writer = await handle.createWritable();
            await writer.write(file);
            await writer.close();
            feedback.textContent = '바로가기를 저장했습니다.';
            return;
        } catch (error) {
            if (error.name === 'AbortError') return;
        }
    }
    const download = document.createElement('a');
    download.href = URL.createObjectURL(file);
    download.download = filename;
    download.click();
    setTimeout(() => URL.revokeObjectURL(download.href), 30000);
    feedback.textContent = '다운로드한 바로가기 파일을 바탕화면으로 옮겨 주세요.';
};

function remember(token, expiresAt) {
    try {
        localStorage.setItem(sessionKey, JSON.stringify({ token, expiresAt }));
    } catch {
        // The current tab still works if browser storage is blocked.
    }
}

function rememberedSession() {
    try {
        const saved = JSON.parse(localStorage.getItem(sessionKey));
        if (typeof saved?.token === 'string' && saved.expiresAt > Date.now()) return saved.token;
        localStorage.removeItem(sessionKey);
    } catch {
        // Browser storage may be unavailable.
    }
    return null;
}

async function request(path, data, token) {
    const response = await fetch(projectUrl + path, {
        method: 'POST',
        cache: 'no-store',
        headers: {
            apikey: publishableKey,
            'Content-Type': 'application/json',
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const error = new Error('Request failed');
        error.status = response.status;
        throw error;
    }
    return response.status === 204 ? null : response.json();
}

function rpc(name, data = {}, token = session) {
    if (token && typeof token === 'object' && (name === 'read' || name === 'status')) {
        return request('/rest/v1/rpc/lv2_email_view', { address: token.email, status_only: name === 'status' });
    }
    return request('/rest/v1/rpc/lv2_' + name, data, token);
}

function clear(message, forget = true) {
    session = null;
    try {
        if (forget) localStorage.removeItem(sessionKey);
    } catch {
        // Browser storage may be unavailable.
    }
    el('dashboard').hidden = true;
    el('management').close();
    el('open-management').hidden = true;
    el('management-status').textContent = '';
    el('notices').replaceChildren();
    el('members').replaceChildren();
    el('search').value = '';
    el('notice-kind').value = '';
    notices = [];
    snapshotVersion = undefined;
    activeRole = undefined;
    el('review-dialog').close();
    pageIndex = 0;
    selectedBranch = '';
    updateFilters();
    renderNotices();
    el('login').hidden = false;
    el('status').textContent = message;
}

async function readMembers(token) {
    const members = await rpc('members', {}, token);
    if (token !== session) return;
    el('members').replaceChildren(...members.map(({ email }) => {
        const row = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = '접속권 회수';
        button.onclick = () => changeReader(email, false);
        row.append(email + ' ', button);
        return row;
    }));
    return members;
}

async function changeReader(address, enabled) {
    const token = session;
    try {
        await rpc('set_reader', { address, enabled }, token);
        const members = await readMembers(token);
        if (token !== session) return;
        if (enabled && !members.some(({ email }) => email === address.trim().toLowerCase())) {
            el('management-status').textContent = '목록에 추가되지 않았습니다. 마스터로 이미 등록된 이메일인지 확인하세요.';
        } else {
            el('management-status').textContent = enabled ? '일반 사용자 목록에 등록했습니다.' : '접속권을 회수했습니다.';
        }
    } catch {
        if (token === session) el('management-status').textContent = '권한 또는 일반 사용자 정원(17명)을 확인하세요.';
    }
}

function updateFilters() {
    const select = el('source');
    const current = select.value;
    const values = [...new Set(notices.map((notice) => notice.source).filter(Boolean))];
    values.sort((left, right) => left.localeCompare(right, 'ko'));
    select.replaceChildren(new Option('전체', ''), ...values.map((value) => new Option(value, value)));
    select.value = values.includes(current) ? current : '';
    const tabs = el('branch-tabs');
    tabs.replaceChildren(...['', ...branches, '기타'].map((branch) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = branch || '전체';
        button.setAttribute('aria-pressed', String(branch === selectedBranch));
        button.onclick = () => {
            selectedBranch = branch;
            for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab === button));
            resetResults();
        };
        return button;
    }));
}

function renderNotices() {
    const query = el('search').value.trim().toLowerCase();
    const source = el('source').value;
    const branch = selectedBranch;
    const buildingOnly = el('notice-kind').value === 'building';
    const matches = notices.filter((notice) =>
        (!source || notice.source === source) &&
        (!branch || noticeBranch(notice) === branch) &&
        (!buildingOnly || notice.is_building === true) &&
        [notice.title, notice.source, notice.branch, noticeBranch(notice)].join(' ').toLowerCase().includes(query));
    const pageCount = Math.max(1, Math.ceil(matches.length / pageSize));
    pageIndex = Math.min(pageIndex, pageCount - 1);
    el('results').textContent = matches.length ? `검색 결과 ${matches.length}건 · 공고일 최신순` : '조건에 맞는 공고가 없습니다.';
    el('pagination').hidden = pageCount === 1;
    el('page-number').textContent = `${pageIndex + 1} / ${pageCount}`;
    el('previous').disabled = pageIndex === 0;
    el('next').disabled = pageIndex === pageCount - 1;
    const start = pageIndex * pageSize;
    el('notices').replaceChildren(...matches.slice(start, start + pageSize).map((notice) => {
        const row = document.createElement('li');
        const meta = document.createElement('div');
        meta.className = 'notice-meta';
        meta.textContent = [notice.date, notice.source, noticeBranch(notice), notice.is_building && '건축 인허가'].filter(Boolean).join(' · ');
        const title = document.createElement('h3');
        title.className = 'notice-title';
        title.textContent = notice.title;
        const actions = document.createElement('div');
        actions.className = 'notice-actions';
        row.append(meta, title, actions);
        if (notice.url && /^https?:\/\//i.test(notice.url)) {
            const link = document.createElement('a');
            link.href = notice.url;
            link.textContent = '공식 원문';
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            actions.append(link);
        }
        if (!notice.is_building) {
            const map = document.createElement(notice.map_query ? 'a' : 'span');
            map.className = notice.map_query ? 'map-action' : 'map-action map-unavailable';
            if (notice.map_query) {
                map.href = 'https://map.naver.com/p/search/' + encodeURIComponent(notice.map_query);
                map.target = '_blank';
                map.rel = 'noopener noreferrer';
                map.textContent = '위치 보기 ↗';
                map.setAttribute('aria-label', `위치 보기, 네이버 지도에서 ${notice.map_query} 검색`);
                map.title = notice.map_query;
            } else {
                map.textContent = '위치 미확인';
            }
            actions.append(map);
        }
        if (activeRole === 'master' && notice.id) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = '영업 검토';
            button.onclick = () => openReview(notice);
            actions.append(button);
        }
        return row;
    }));
}

async function load() {
    const token = session;
    const { role, snapshot } = await rpc('read', {}, token);
    if (token !== session) return;
    const version = snapshot?.updated_at ?? null;
    const roleChanged = role !== activeRole;
    activeRole = role;
    if (version !== snapshotVersion) {
        snapshotVersion = version;
        notices = [...(snapshot?.notices || [])].sort((left, right) =>
            (right.date || '').localeCompare(left.date || ''));
        el('summary').textContent = snapshot
            ? `자료 반영 ${new Date(version).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })} · ${notices.length}건`
            : '반영된 공고가 없습니다.';
        updateFilters();
        renderNotices();
    } else if (roleChanged) {
        renderNotices();
    }
    el('open-management').hidden = role !== 'master';
    if (role !== 'master') el('management').close();
    if (token !== session) return;
    el('login').hidden = true;
    el('dashboard').hidden = false;
}

async function openReview(notice) {
    const token = session;
    const dialog = el('review-dialog');
    if (dialog.open || activeRole !== 'master') return;
    const current = { id: notice.id, token, revision: 0 };
    review = current;
    el('review-notice').textContent = notice.title;
    el('review-status').textContent = '기록을 불러오는 중입니다.';
    el('review-save').disabled = true;
    el('review-form').reset();
    dialog.showModal();
    try {
        const record = await rpc('review', { target_id: notice.id }, token);
        if (current !== review || token !== session) return;
        current.revision = record?.revision ?? 0;
        el('review-stage').value = record?.stage ?? '미검토';
        el('review-memo').value = record?.memo ?? '';
        el('review-due').value = record?.due ?? '';
        el('review-task').value = record?.task ?? '';
        el('review-status').textContent = '';
        el('review-save').disabled = false;
    } catch {
        if (current === review) el('review-status').textContent = '기록을 불러오지 못했습니다.';
    }
}

el('review-form').onsubmit = async (event) => {
    event.preventDefault();
    const current = review;
    if (!current || current.token !== session) return;
    const save = el('review-save');
    save.disabled = true;
    try {
        const record = await rpc('save_review', {
            target_id: current.id,
            new_stage: el('review-stage').value,
            new_memo: el('review-memo').value,
            new_due: el('review-due').value || null,
            new_task: el('review-task').value,
            base_revision: current.revision,
        }, current.token);
        if (review !== current) return;
        current.revision = record.revision;
        el('review-status').textContent = '영업 검토를 저장했습니다.';
        save.disabled = false;
    } catch (error) {
        if (review !== current) return;
        el('review-status').textContent = error.status === 409
            ? '다른 담당자가 먼저 저장했습니다. 입력 내용을 복사한 뒤 창을 다시 열어 주세요.'
            : '저장하지 못했습니다. 연결 상태와 접속권을 확인하세요.';
        save.disabled = error.status === 409;
    }
};
el('review-close').onclick = () => el('review-dialog').close();
el('review-dialog').onclose = () => {
    review = undefined;
    el('review-form').reset();
};

el('send').onsubmit = async (event) => {
    event.preventDefault();
    if (!projectUrl || !publishableKey.startsWith('sb_publishable_')) {
        el('status').textContent = '접속 환경 설정이 필요합니다.';
        return;
    }
    const email = el('email').value.trim().toLowerCase();
    if (emailViewEnabled && event.submitter === el('direct-reader')) {
        const reader = { email };
        session = reader;
        try {
            await load();
            if (session === reader) el('status').textContent = '';
        } catch (error) {
            if (session === reader) {
                clear(error.status === 401 || error.status === 403
                    ? '승인 목록에 등록된 업무 이메일을 입력하세요.'
                    : '공고 조회에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.', false);
            }
        }
        return;
    }
    try {
        await request('/auth/v1/otp', { email, create_user: true });
        el('status').textContent = '업무 이메일로 받은 로그인 링크를 열어 주세요.';
    } catch {
        el('status').textContent = '링크를 요청할 수 없습니다. 등록 이메일과 발송 간격을 확인하세요.';
    }
};

async function loginFromEmail() {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const callback = params.has('access_token') || params.has('error');
    if (callback) history.replaceState(null, '', window.location.pathname + window.location.search);
    const token = callback ? params.get('access_token') : rememberedSession();
    if (!callback && !token) return;
    if (!token || params.has('error')) {
        clear('로그인 링크를 사용할 수 없습니다. 새 링크를 요청하세요.');
        return;
    }
    try {
        session = token;
        await load();
        if (session === token) {
            const expiresAt = Number(params.get('expires_at')) * 1000;
            if (callback && expiresAt > Date.now()) remember(token, expiresAt);
            el('status').textContent = '';
        }
    } catch {
        clear('로그인할 수 없습니다. 승인된 이메일로 새 링크를 요청하세요.');
    }
}

void loginFromEmail();

function resetResults() {
    pageIndex = 0;
    renderNotices();
}

el('search').oninput = resetResults;
el('source').onchange = resetResults;
el('notice-kind').onchange = resetResults;
el('open-management').onclick = async () => {
    if (activeRole !== 'master') return;
    el('management-status').textContent = '목록을 불러오는 중입니다.';
    el('management').showModal();
    try {
        await readMembers(session);
        if (el('management').open) el('management-status').textContent = '';
    } catch {
        if (el('management').open) el('management-status').textContent = '사용자 목록을 불러오지 못했습니다.';
    }
};
el('previous').onclick = () => {
    pageIndex = Math.max(0, pageIndex - 1);
    renderNotices();
};
el('next').onclick = () => {
    pageIndex += 1;
    renderNotices();
};
el('add').onsubmit = async (event) => {
    event.preventDefault();
    await changeReader(el('reader').value, true);
};
el('logout').onclick = () => clear('로그아웃했습니다.');
window.addEventListener('storage', (event) => {
    if ((event.key === sessionKey || event.key === null) && typeof session === 'string' && rememberedSession() !== session) {
        clear('다른 탭에서 로그인 상태가 변경되었습니다. 다시 접속해 주세요.', false);
    }
});
async function checkAccess() {
    const token = session;
    if (!token || checkingAccess) return;
    checkingAccess = true;
    try {
        const { role, updated_at: version } = await rpc('status', {}, token);
        if (token !== session) return;
        if (role !== activeRole || version !== snapshotVersion) {
            await load();
        }
        if (token === session && el('dashboard').hidden) {
            el('dashboard').hidden = false;
            el('status').textContent = '';
        }
    } catch (error) {
        if (token !== session) return;
        if (error.status === 401 || error.status === 403) {
            clear('접속권 또는 로그인 유효기간을 확인하고 다시 로그인하세요.');
        } else {
            el('review-dialog').close();
            el('management').close();
            el('dashboard').hidden = true;
            el('status').textContent = '공고 조회 연결을 확인하고 있습니다. 잠시 후 자동으로 다시 시도합니다.';
        }
    } finally {
        checkingAccess = false;
    }
}

setInterval(checkAccess, 60000);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void checkAccess();
});
