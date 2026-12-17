import { projectUrl, publishableKey } from './config.js';

const el = (id) => document.getElementById(id);
let session = null;
const sessionKey = 'lv2-session:' + projectUrl;
const pageSize = 30;
let notices = [];
let snapshotVersion;
let pageIndex = 0;
let activeRole;
let checkingAccess = false;

el('shortcut').onclick = () => {
    const page = new URL(window.location.href);
    if (page.protocol !== 'https:' || page.hostname === 'localhost') {
        el('shortcut-status').textContent = '배포된 LV2 웹 주소에서 바로가기를 받을 수 있습니다.';
        return;
    }
    page.search = '';
    page.hash = '';
    const file = new Blob(['[InternetShortcut]\r\nURL=' + page.href + '\r\n'],
        { type: 'application/internet-shortcut' });
    const download = document.createElement('a');
    download.href = URL.createObjectURL(file);
    download.download = 'LV2 사업개발 대시보드.url';
    download.click();
    setTimeout(() => URL.revokeObjectURL(download.href), 30000);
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
    el('management').hidden = true;
    el('notices').replaceChildren();
    el('members').replaceChildren();
    el('search').value = '';
    notices = [];
    snapshotVersion = undefined;
    activeRole = undefined;
    pageIndex = 0;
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
}

async function changeReader(address, enabled) {
    const token = session;
    try {
        await rpc('set_reader', { address, enabled }, token);
        await readMembers(token);
        if (token === session) el('status').textContent = enabled ? '허용 목록을 갱신했습니다.' : '접속권을 회수했습니다.';
    } catch {
        if (token === session) el('status').textContent = '권한 또는 일반 사용자 정원(17명)을 확인하세요.';
    }
}

function updateFilters() {
    for (const field of ['source', 'branch']) {
        const select = el(field);
        const current = select.value;
        const values = [...new Set(notices.map((notice) => notice[field]).filter(Boolean))];
        values.sort((left, right) => left.localeCompare(right, 'ko'));
        select.replaceChildren(new Option('전체', ''), ...values.map((value) => new Option(value, value)));
        select.value = values.includes(current) ? current : '';
    }
}

function renderNotices() {
    const query = el('search').value.trim().toLowerCase();
    const source = el('source').value;
    const branch = el('branch').value;
    const matches = notices.filter((notice) =>
        (!source || notice.source === source) &&
        (!branch || notice.branch === branch) &&
        [notice.title, notice.source, notice.branch].join(' ').toLowerCase().includes(query));
    const pageCount = Math.max(1, Math.ceil(matches.length / pageSize));
    pageIndex = Math.min(pageIndex, pageCount - 1);
    el('results').textContent = matches.length ? `검색 결과 ${matches.length}건` : '조건에 맞는 공고가 없습니다.';
    el('pagination').hidden = pageCount === 1;
    el('page-number').textContent = `${pageIndex + 1} / ${pageCount}`;
    el('previous').disabled = pageIndex === 0;
    el('next').disabled = pageIndex === pageCount - 1;
    const start = pageIndex * pageSize;
    el('notices').replaceChildren(...matches.slice(start, start + pageSize).map((notice) => {
        const row = document.createElement('li');
        row.textContent = [notice.date, notice.source, notice.title, notice.branch].join(' · ');
        if (notice.url && /^https?:\/\//i.test(notice.url)) {
            const link = document.createElement('a');
            link.href = notice.url;
            link.textContent = '공식 원문';
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            row.append(' ', link);
        }
        return row;
    }));
}

async function load() {
    const token = session;
    const { role, snapshot } = await rpc('read', {}, token);
    if (token !== session) return;
    const version = snapshot?.updated_at ?? null;
    if (version !== snapshotVersion) {
        snapshotVersion = version;
        notices = snapshot?.notices || [];
        el('summary').textContent = snapshot
            ? `자료 반영 ${new Date(version).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })} · ${notices.length}건`
            : '반영된 공고가 없습니다.';
        updateFilters();
        renderNotices();
    }
    el('management').hidden = role !== 'master';
    if (role === 'master') await readMembers(token);
    if (token !== session) return;
    activeRole = role;
    el('login').hidden = true;
    el('dashboard').hidden = false;
}

el('send').onsubmit = async (event) => {
    event.preventDefault();
    if (!projectUrl || !publishableKey.startsWith('sb_publishable_')) {
        el('status').textContent = '접속 환경 설정이 필요합니다.';
        return;
    }
    const email = el('email').value.trim().toLowerCase();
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
el('branch').onchange = resetResults;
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
    if ((event.key === sessionKey || event.key === null) && session && rememberedSession() !== session) {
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
        } else if (role === 'master') {
            await readMembers(token);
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
