import * as config from './config.js?v=20261218-search';

const el = (id) => document.getElementById(id);
const { projectUrl, publishableKey, emailViewEnabled = false, groupAccessEnabled = false } = config;
el('direct-reader').hidden = !emailViewEnabled;
let session = null;
const sessionKey = 'lv2-session:' + projectUrl;
const reviewBrowserKey = sessionKey + ':review-browser-key';
const pageSize = 30;
let notices = [];
let snapshotVersion;
let pageIndex = 0;
let selectedBranch = '';
const branches = ['남부지사', '중부지사', '동부지사', '기장지사', '울산지사'];
const accessGroups = ['본부', ...branches];
let activeGroup;
let memberGroupsAvailable = false;

function groupOptions(selected = '') {
    return [new Option('소속 지정', '', false, selected === ''),
        ...accessGroups.map((group) => new Option(group, group, false, group === selected))];
}

el('reader-group').replaceChildren(...groupOptions());

function noticeBranch(notice) {
    return branches.includes(notice.branch) ? notice.branch : '기타';
}

function locationCity(notice) {
    const source = notice.source || '';
    return branches.includes(notice.branch)
        ? (notice.branch === '울산지사' ? '울산' : '부산')
        : (source.startsWith('울산') ? '울산' : source.startsWith('부산') ? '부산' : '');
}

function locationSearchUrl(notice, channel) {
    const title = (notice.title || '').trim();
    if (!title) return '';
    const city = locationCity(notice);
    const subject = title.replace(/\.{3}$|…$/u, '').trim();
    if (!subject) return '';
    const query = [city && !subject.includes(city) ? city : '', subject].filter(Boolean).join(' ');
    return 'https://search.naver.com/search.naver?' + new URLSearchParams({ where: channel, query });
}

function locationCandidates(excerpt, city) {
    const text = excerpt.normalize('NFKC').replace(/\s+/gu, ' ').trim();
    const cityName = '(?:(?:부산|울산)(?:광역시)? )?';
    const district = '(?:[가-힣]{1,8}(?:구|군) )?';
    const neighborhood = '(?:[가-힣0-9]{1,15}(?:읍|면) )?[가-힣0-9]{1,18}(?:동|리|가|읍|면)';
    const lot = new RegExp(`(?<![가-힣0-9])${cityName}${district}${neighborhood} (?:산 ?)?[0-9]{1,5}(?:-[0-9]{1,5})?(?![0-9-])`, 'gu');
    const road = new RegExp(`(?<![가-힣0-9])${cityName}${district}[가-힣0-9·]{1,24}(?:대로|로|길) [0-9]{1,5}(?:-[0-9]{1,5})?(?![0-9-])`, 'gu');
    const area = new RegExp(`(?<![가-힣0-9])${cityName}${district}${neighborhood}(?= (?:일원|일대|부지)|[은는이가] 사업)`, 'gu');
    const result = new Set();
    for (const pattern of [lot, road, area]) {
        for (const match of text.matchAll(pattern)) {
            const address = match[0];
            if ([...result].some((known) => known.includes(address))) continue;
            result.add(city && !/^(?:부산|울산)/u.test(address) ? `${city} ${address}` : address);
        }
    }
    return [...result].slice(0, 10);
}

let locationNotice;
function openLocationSearch(notice) {
    locationNotice = notice;
    el('location-form').reset();
    el('location-status').textContent = '';
    el('location-candidates').replaceChildren();
    el('location-notice').textContent = notice.title;
    el('location-news').href = locationSearchUrl(notice, 'news');
    el('location-cafe').href = locationSearchUrl(notice, 'cafe');
    el('location-dialog').showModal();
}

el('location-form').onsubmit = (event) => {
    event.preventDefault();
    if (!locationNotice) return;
    const candidates = locationCandidates(el('location-evidence').value, locationCity(locationNotice));
    el('location-status').textContent = candidates.length
        ? '본문에서 찾은 위치 후보입니다. 원문에서 사업부지와 일치하는지 확인하세요.'
        : '지번·도로명주소·행정 지명을 찾지 못했습니다. 위치가 나온 문장을 다시 붙여넣어 주세요.';
    el('location-candidates').replaceChildren(...candidates.map((address) => {
        const row = document.createElement('li');
        const link = document.createElement('a');
        link.textContent = address + ' · 네이버 지도 ↗';
        link.href = 'https://map.naver.com/p/search/' + encodeURIComponent(address);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        row.append(link);
        return row;
    }));
};
el('location-dialog').onclose = () => {
    locationNotice = undefined;
    el('location-form').reset();
    el('location-candidates').replaceChildren();
};
let activeRole;
let checkingAccess = false;
let review;

el('shortcut').onclick = async () => {
    const page = new URL('./', window.location.href).href;
    const feedback = el('shortcut-status');
    const field = el('copy-url');
    try {
        await navigator.clipboard.writeText(page);
        field.hidden = true;
        feedback.textContent = 'LV2 주소를 복사했습니다.';
    } catch {
        field.value = page;
        field.hidden = false;
        field.focus();
        field.select();
        feedback.textContent = '선택된 주소를 복사해 주세요.';
    }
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

function sessionEmail(token) {
    try {
        const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        return JSON.parse(atob(payload)).email?.toLowerCase() || '';
    } catch {
        return '';
    }
}

function browserReviewKey(email) {
    const storageKey = reviewBrowserKey + ':' + email;
    let key = localStorage.getItem(storageKey);
    if (!key) {
        key = crypto.randomUUID();
        localStorage.setItem(storageKey, key);
    }
    return key;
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
    if (token && typeof token === 'object' && ['review_entries', 'append_review'].includes(name)) {
        return request('/rest/v1/rpc/lv2_email_' + name, {
            ...data, address: token.email, browser_key: browserReviewKey(token.email),
        });
    }
    if (token && typeof token === 'object' && name === 'claim_notice_branch') {
        return request('/rest/v1/rpc/lv2_email_claim_notice_branch', { ...data, address: token.email });
    }
    return request('/rest/v1/rpc/lv2_' + name, data, token);
}

function clear(message, forget = true) {
    session = null;
    try {
        if (forget) {
            localStorage.removeItem(sessionKey);
        }
    } catch {
        // Browser storage may be unavailable.
    }
    el('dashboard').hidden = true;
    el('management').close();
    el('location-dialog').close();
    el('open-management').hidden = true;
    el('management-status').textContent = '';
    el('notices').replaceChildren();
    el('members').replaceChildren();
    memberGroupsAvailable = false;
    el('search').value = '';
    el('notice-kind').value = '';
    el('notice-period').value = '';
    el('search-field').value = '';
    el('show-all-notices').checked = false;
    el('source').value = '';
    notices = [];
    snapshotVersion = undefined;
    activeRole = undefined;
    activeGroup = undefined;
    el('review-dialog').close();
    pageIndex = 0;
    selectedBranch = '';
    updateFilters();
    renderNotices();
    el('login').hidden = false;
    el('status').textContent = message;
}

async function readMembers(token) {
    let members;
    let grouped = true;
    try {
        members = await rpc('group_members', {}, token);
    } catch (error) {
        if (error.status !== 404 || typeof token !== 'string') {
            el('review-status').textContent = error.status === 404
                ? '공고 조회에서 저장 기능을 사용하려면 운영 설정을 적용해 주세요.'
                : '기록을 불러오지 못했습니다. 공고 관할과 접속권을 확인하세요.';
            return;
        }
        current.legacy = true;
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
}

function renderReviewEntries(result) {
    const entries = Array.isArray(result) ? result : result.entries;
    const total = Array.isArray(result) ? result.length : result.total;
    el('review-entries').replaceChildren(...entries.map(({ stage, memo, due, task }) => {
        const row = document.createElement('li');
        row.textContent = [stage, memo, due, task].filter(Boolean).join(' · ').replace(/\s+/g, ' ');
        return row;
    }));
    el('review-count').textContent = Array.isArray(result)
        ? `저장된 검토 ${total}건 / 5건`
        : `이 브라우저에서 작성 ${entries.length}건 · 공고 전체 ${total}건 / 5건`;
    el('review-save').disabled = total >= 5;
    el('review-status').textContent = total >= 5 ? '공고당 최대 5건까지 저장할 수 있습니다.' : '';
    return total;
}

el('review-form').onsubmit = async (event) => {
    event.preventDefault();
    const current = review;
    if (!current || current.token !== session) return;
    const save = el('review-save');
    save.disabled = true;
    try {
        const entry = {
            target_id: current.id,
            new_stage: el('review-stage').value,
            new_memo: el('review-memo').value.trim(),
            new_due: el('review-due').value || null,
            new_task: el('review-task').value.trim(),
        };
        if (current.legacy) {
            const record = await rpc('save_review', { ...entry, base_revision: current.revision }, current.token);
            if (review !== current) return;
            current.revision = record.revision;
            el('review-status').textContent = '영업 검토를 저장했습니다.';
            save.disabled = false;
            return;
        }
        if (entry.new_stage === '미검토' && !entry.new_memo && !entry.new_due && !entry.new_task) {
            el('review-status').textContent = '검토 내용 또는 후속 일정을 입력하세요.';
            save.disabled = false;
            return;
        }
        current.submissionId ??= crypto.randomUUID();
        const entries = await rpc('append_review', { ...entry, submission_id: current.submissionId }, current.token);
        if (review !== current) return;
        current.submissionId = null;
        el('review-form').reset();
        if (renderReviewEntries(entries) < 5) el('review-status').textContent = '저장했습니다. 다음 검토를 작성할 수 있습니다.';
    } catch (error) {
        if (review !== current) return;
        el('review-status').textContent = error.status === 409
            ? '다른 담당자의 저장으로 기록이 변경됐습니다. 입력 내용을 복사한 뒤 창을 다시 열어 주세요.'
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
        const verified = rememberedSession();
        if (verified && sessionEmail(verified) === email) {
            session = verified;
            try {
                await load();
                if (session === verified) el('status').textContent = '';
                return;
            } catch {
                if (session !== verified) return;
            }
        }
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
el('notice-period').onchange = resetResults;
el('search-field').onchange = resetResults;
el('show-all-notices').onchange = resetResults;
el('clear-filters').onclick = () => {
    el('show-all-notices').checked = false;
    for (const id of ['search', 'source', 'notice-kind', 'notice-period', 'search-field']) el(id).value = '';
    selectedBranch = branches.includes(activeGroup) ? activeGroup : '';
    updateFilters();
    resetResults();
};
el('open-management').onclick = async () => {
    if (activeRole !== 'master') return;
    el('management-status').textContent = '목록을 불러오는 중입니다.';
    el('add').hidden = true;
    el('member-count').textContent = '';
    el('members').replaceChildren();
    el('management').showModal();
    try {
        await readMembers(session);
        if (el('management').open && activeRole === 'master') {
            el('add').hidden = false;
            el('management-status').textContent = memberGroupsAvailable
                ? '마스터의 소속은 본부입니다. 기존 소속 미지정 계정은 지정할 때까지 종전 범위로 조회합니다.'
                : '소속을 표시하려면 Supabase에 사용자 소속 설정을 적용해 주세요.';
        }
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
    if (await changeReader(el('reader').value, true, el('reader-group').value)) {
        el('add').reset();
    }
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
        const { role, group, updated_at: version } = await rpc('status', {}, token);
        if (token !== session) return;
        if (role !== activeRole || group !== activeGroup || version !== snapshotVersion) {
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
