import * as config from './config.js?v=20261218-search';

const reviewEnabled = false;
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

function branchLabel(value) {
    return branches.includes(value) ? value.slice(0, -2) : value;
}
const accessGroups = ['본부', ...branches];
let activeGroup;
let memberGroupsAvailable = false;

function groupOptions(selected = '') {
    return [new Option('소속 지정', '', false, selected === ''),
        ...accessGroups.map((group) => new Option(branchLabel(group), group, false, group === selected))];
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

function browserReviewKey(email) {
    const storageKey = reviewBrowserKey + ':' + email;
    let key = localStorage.getItem(storageKey);
    if (!key) {
        key = crypto.randomUUID();
        localStorage.setItem(storageKey, key);
    }
    return key;
}

async function request(path, data, token, method = 'POST') {
    const response = await fetch(projectUrl + path, {
        method,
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
        if (path === '/auth/v1/user' && method === 'PUT') {
            const details = await response.json().catch(() => null);
            error.code = details?.code ?? details?.error_code;
        }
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

function reviewRequest(name, data, token = session) {
    if (typeof token === 'string') return rpc(name, data, token);
    const credentials = { address: token.email };
    if (name === 'manage_review') credentials.browser_key = browserReviewKey(token.email);
    return request('/rest/v1/rpc/lv2_' + name, { ...data, ...credentials });
}

let reviewedSequence = 0;
async function loadReviewedNotices(token = session) {
    if (!reviewEnabled || !token) return;
    const sequence = ++reviewedSequence;
    try {
        const ids = new Set(await reviewRequest('reviewed_notices', {}, token));
        if (sequence !== reviewedSequence || token !== session) return;
        const saved = notices.filter((notice) => ids.has(notice.id));
        const groups = groupMatchingNotices(saved);
        el('reviewed-status').textContent = groups.length
            ? `공고일 기준 ${groups.length}건` : '최근 6개월에 검토가 등록된 공고가 없습니다.';
        el('reviewed-list').replaceChildren(...groups.map((group) => {
            const row = document.createElement('li');
            const notice = group[0];
            row.append(`${notice.date} · ${notice.title} `);
            if (/^https?:\/\//i.test(notice.url || '')) {
                const link = document.createElement('a');
                link.href = notice.url;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                link.textContent = '공식 원문';
                row.append(link);
            }
            for (const original of group) {
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = group.length === 1 ? '영업 검토' : `영업 검토 · ${original.source}`;
                button.onclick = () => openReview(original);
                row.append(button);
            }
            return row;
        }));
    } catch {
        if (sequence === reviewedSequence && token === session) {
            el('reviewed-status').textContent = '검토 공고 목록을 불러오지 못했습니다.';
        }
    }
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
    el('reviewed-list').replaceChildren();
    el('reviewed-status').textContent = '';
    reviewedSequence++;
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
        if (error.status !== 404) throw error;
        grouped = false;
        members = await rpc('members', {}, token);
    }
    if (token !== session) return;
    memberGroupsAvailable = grouped;
    el('reader-group-field').hidden = !grouped;
    el('reader-group').disabled = !grouped;
    el('reader-group').required = grouped;
    el('member-count').textContent = `등록 일반 사용자 ${members.length}명 / 27명`;
    const groupOrder = new Map(accessGroups.map((group, index) => [group, index]));
    const sortedMembers = [...members].sort((left, right) =>
        (groupOrder.get(left.access_group) ?? accessGroups.length)
        - (groupOrder.get(right.access_group) ?? accessGroups.length)
        || left.email.localeCompare(right.email, 'ko'));
    el('members').replaceChildren(...sortedMembers.map(({ email, access_group: group }) => {
        const id = email.replace(/@lx\.or\.kr$/i, '');
        const row = document.createElement('li');
        const move = document.createElement('select');
        move.setAttribute('aria-label', `${id} 소속 변경`);
        move.replaceChildren(...groupOptions(group || ''));
        move.options[0].textContent = '소속 미지정';
        move.options[0].disabled = true;
        const saveGroup = document.createElement('button');
        saveGroup.type = 'button';
        saveGroup.textContent = '소속 저장';
        saveGroup.disabled = true;
        move.onchange = () => { saveGroup.disabled = !move.value || move.value === group; };
        saveGroup.onclick = async () => {
            move.disabled = true;
            saveGroup.disabled = true;
            if (!await changeReader(email, true, move.value, true)) {
                move.disabled = false;
                saveGroup.disabled = false;
            }
        };
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = '접속권 회수';
        button.onclick = () => changeReader(email, false);
        const identity = document.createElement('span');
        identity.className = 'member-email';
        identity.textContent = id;
        row.append(identity);
        if (grouped) row.append(move, saveGroup);
        row.append(button);
        return row;
    }));
    return members;
}

async function changeReader(address, enabled, group, moving = false) {
    const token = session;
    try {
        if (enabled && memberGroupsAvailable) {
            await rpc('assign_reader', { address, new_group: group }, token);
        } else {
            await rpc('set_reader', { address, enabled }, token);
        }
        const members = await readMembers(token);
        if (token !== session) return false;
        if (enabled && !members.some(({ email }) => email.replace(/@lx\.or\.kr$/i, '') === address.trim().toLowerCase().replace(/@lx\.or\.kr$/i, ''))) {
            el('management-status').textContent = '목록에 추가되지 않았습니다. 마스터로 이미 등록된 이메일인지 확인하세요.';
            return false;
        }
        el('management-status').textContent = moving
            ? `소속을 ${group}(으)로 변경했습니다.`
            : enabled ? '일반 사용자 목록에 등록했습니다.' : '접속권을 회수했습니다.';
        return true;
    } catch {
        if (token === session) el('management-status').textContent = '아이디 형식, 권한 또는 일반 사용자 정원(27명)을 확인하세요.';
        return false;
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
    const visibleBranches = branches.includes(activeGroup) ? [activeGroup, '기타'] : ['', ...branches, '기타'];
    tabs.replaceChildren(...visibleBranches.map((branch) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = branchLabel(branch) || '전체';
        button.setAttribute('aria-pressed', String(branch === selectedBranch));
        button.onclick = () => {
            selectedBranch = branch;
            for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab === button));
            resetResults();
        };
        return button;
    }));
}

function normalizedSearch(value) {
    return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function searchTerms(query) {
    return [...query.matchAll(/"([^"]+)"|([^"\s]+)/g)]
        .map((match) => normalizedSearch(match[1] || match[2])).filter(Boolean);
}

function noticeKindMatches(notice, kind) {
    if (!kind) return true;
    if (kind === 'building') return notice.is_building === true;
    if (notice.is_building) return false;
    const title = normalizedSearch(notice.title).replace(/\s+/g, '');
    const source = normalizedSearch(notice.source).replace(/\s+/g, '');
    switch (kind) {
        case 'development': return /개발행위허가/.test(title + source);
        case 'compensation': return /보상계획|토지보상|수용재결|보상협의/.test(title);
        case 'procurement': return /입찰|발주계획|사전규격/.test(title + source);
        case 'planning': return /도시(?:관리|군관리)계획|지구단위계획|실시계획|사업시행(?:인가|계획)|지형도면/.test(title);
        default: return false;
    }
}

function monthStart(today) {
    const [year, month, day] = today.split('-').map(Number);
    const lastDay = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, month - 2, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

function noticeDateMatches(date, period, today) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return false;
    const dateTime = Date.parse(date);
    if (!Number.isFinite(dateTime) || new Date(dateTime).toISOString().slice(0, 10) !== date) return false;
    if (date < monthStart(today) || date > today) return false;
    if (!period) return true;
    const days = (Date.parse(today) - dateTime) / 86400000;
    return days >= 0 && days < Number(period);
}

function hasLocalNoticeOriginal(notice) {
    try {
        const url = new URL(notice.url);
        if (!['https:', 'http:'].includes(url.protocol)) return false;
        const source = normalizedSearch(notice.source).replace(/\s+/g, '');
        const title = normalizedSearch(notice.title).replace(/\s+/g, '');
        if (/개발행위허가/.test(source + title)
            && (/전국/.test(source + title) || /\/svItemDet\.jsp$/i.test(url.pathname))) return false;
        if (branches.includes(notice.branch)) return true;
        // Keep unassigned notices only when the link identifies a specific official record.
        const path = url.pathname;
        return /\/transfer\/notice\/\d+\.ulsan$/i.test(path)
            || (/\/gvGosiDet\.jsp$/i.test(path) && Boolean(url.searchParams.get('seq')))
            || (/\/OfrAction\.do$/i.test(path) && Boolean(url.searchParams.get('not_ancmt_mgt_no')))
            || (/OrderPlanDetailCmd\.dev$/i.test(path) && Boolean(url.searchParams.get('odrplanNum')));
    } catch {
        return false;
    }
}

function isLandOpportunity(notice) {
    const title = normalizedSearch(notice.title).replace(/\s+/g, '');
    const source = normalizedSearch(notice.source).replace(/\s+/g, '');
    const excluded = /지적재조사|도로(?:굴착|점용|무단점용|명주소|정비보|지정)|(?:소)?하천점용|공유수면점[·ㆍ]?사용|적치물|변상금|구매|관급자재|지급자재|제작및납품|채용|면접|기간제근로자|보수공사|폐기물처리|유지관리|환경정비공사|재해영향성검토용역|수립지침.*행정예고|건설사업관리용역|활력있고아름다운거리조성/;
    if (excluded.test(title)) return false;
    const milestones = /공사착공|사업착공|보상계획|토지보상|부지매입|부지조성공사|실시계획.{0,15}(인가|승인)|지적(?:확정)?측량/;
    if (/안전(?:관리|점검|확보)|품질(?:관리|점검|향상)|업무협약|투자협약|기술지원|mou/.test(title)
        && !milestones.test(title)) return false;
    return notice.is_building === true || /개발행위허가/.test(source) || milestones.test(title)
        || /지적|측량|토지개발|개발행위|도시개발|도시(?:관리|군관리)?계획|지구단위계획|택지|산업단지|재개발|재건축|도시재생|공공주택|주택건설사업계획|정비구역|토지수용|토지세목|편입토지|사업인정|지형도면|실시계획|공원조성계획|공간정보|디지털트윈/.test(title);
}

function markReviewed(button) {
    button.dataset.reviewed = '';
    button.setAttribute('aria-label', '영업 검토, 저장 기록 있음');
}

function markCurrentReview(id) {
    for (const button of el('notices').querySelectorAll('.review-action')) {
        if (button.dataset.noticeId === id) markReviewed(button);
    }
}

async function loadReviewMarkers(buttons, token) {
    if (!token || !buttons.size) return;
    const data = { target_ids: [...buttons.keys()] };
    try {
        const ids = typeof token === 'string'
            ? await rpc('review_markers', data, token)
            : await request('/rest/v1/rpc/lv2_review_markers', { ...data, address: token.email });
        if (session !== token) return;
        for (const id of ids) {
            const button = buttons.get(id);
            if (button?.isConnected) markReviewed(button);
        }
    } catch {
        // The review dialog remains available if marker data cannot be loaded.
    }
}

function titleMapQuery(notice) {
    const city = locationCity(notice) || (['부산', '울산'].includes(notice.region) ? notice.region : '');
    if (notice.is_building || !city) return '';
    const title = notice.title.normalize('NFKC');
    const district = notice.district ? ` ${notice.district}` : '';
    const parcel = title.match(/(?:([가-힣]{1,7}[구군])\s+)?([가-힣0-9]{1,12}[동리])\s*((?:산\s*)?\d{1,5}(?:-\d{1,5})?)\s*(?:번지|일원)/u);
    if (parcel) return `${city}${parcel[1] ? ' ' + parcel[1] : district} ${parcel[2]} ${parcel[3]}`;
    if (/울산다운\s*2(?:\s*지구|\s*공공주택지구)/u.test(title)) return '울산 울산다운2 공공주택지구';
    const site = title.match(/(?:^|[^가-힣0-9])([가-힣0-9·ㆍ-]{2,24}(?:수변공원|호수공원|공원|유원지|수목원|대학교(?:\s+[가-힣]+캠퍼스)?|산업단지|공단|\d+지구|대로|박물관|대공원|강|천))(?=$|[^가-힣0-9]|\s)/u);
    return site ? `${city}${district} ${site[1]}` : '';
}

function groupMatchingNotices(notices) {
    const groups = new Map();
    for (const notice of notices) {
        const title = normalizedSearch(notice.title).replace(/[\p{P}\s]/gu, '');
        const key = title && notice.official_notice_key
            ? [notice.official_notice_key, notice.date, title].join('|')
            : notice.id || notice.url;
        const group = groups.get(key);
        if (group) group.push(notice);
        else groups.set(key, [notice]);
    }
    return [...groups.values()];
}

function renderNotices() {
    const terms = searchTerms(el('search').value);
    const source = el('source').value;
    const branch = selectedBranch;
    const kind = el('notice-kind').value;
    const period = el('notice-period').value;
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
    const titleOnly = el('search-field').value === 'title';
    const showAll = el('show-all-notices').checked;
    const matches = groupMatchingNotices(notices.filter((notice) => {
        if (!hasLocalNoticeOriginal(notice) || (source && notice.source !== source) || (branch && noticeBranch(notice) !== branch)
            || !noticeKindMatches(notice, kind) || !noticeDateMatches(notice.date, period, today)
            || (!showAll && !isLandOpportunity(notice))) return false;
        const fields = titleOnly ? [notice.title]
            : [notice.title, notice.source, notice.branch, noticeBranch(notice), notice.map_query, titleMapQuery(notice), notice.official_notice_key];
        const searchFields = fields.map(normalizedSearch);
        return terms.every((term) => searchFields.some((field) => field.includes(term)));
    }));
    const pageCount = Math.max(1, Math.ceil(matches.length / pageSize));
    pageIndex = Math.min(pageIndex, pageCount - 1);
    el('results').textContent = matches.length ? `검색 결과 ${matches.length}건 · 공고일 최신순` : '조건에 맞는 공고가 없습니다.';
    el('pagination').hidden = pageCount === 1;
    el('page-number').textContent = `${pageIndex + 1} / ${pageCount}`;
    el('previous').disabled = pageIndex === 0;
    el('next').disabled = pageIndex === pageCount - 1;
    const start = pageIndex * pageSize;
    const reviewButtons = new Map();
    el('notices').replaceChildren(...matches.slice(start, start + pageSize).map((group) => {
        const notice = group.find((item) => item.map_query) || group[0];
        const building = group.some((item) => item.is_building);
        const titleLocation = !building && !notice.map_query && titleMapQuery(notice);
        const mapQuery = !building && (notice.map_query || titleLocation);
        const row = document.createElement('li');
        const meta = document.createElement('div');
        meta.className = 'notice-meta';
        const branchBadge = document.createElement('span');
        branchBadge.className = 'notice-branch';
        branchBadge.textContent = branchLabel(noticeBranch(notice));
        const dateAndSource = [notice.date, notice.source].filter(Boolean).join(' · ');
        const details = [building && '건축 인허가', notice.official_notice_key?.split('|').at(-1)].filter(Boolean).join(' · ');
        if (dateAndSource) meta.append(dateAndSource + ' · ');
        meta.append(branchBadge);
        if (details) meta.append(' · ' + details);
        const title = document.createElement('h3');
        title.className = 'notice-title';
        title.textContent = notice.title;
        row.append(meta, title);
        if (mapQuery) {
            const address = document.createElement('div');
            const label = titleLocation ? '제목의 지명으로 위치 검색'
                : notice.map_kind === 'title_landmark' ? '시설명으로 위치 검색' : '사업 소재지';
            address.textContent = `${label} ${mapQuery}`;
            row.append(address);
        }
        const actions = document.createElement('div');
        actions.className = 'notice-actions';
        row.append(actions);
        if (notice.url && /^https?:\/\//i.test(notice.url)) {
            const link = document.createElement('a');
            link.href = notice.url;
            link.textContent = '공식 원문';
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            actions.append(link);
        }
        if (!building) {
            const map = document.createElement(mapQuery ? 'a' : 'span');
            map.className = mapQuery ? 'map-action' : 'map-action map-unavailable';
            if (mapQuery) {
                map.href = 'https://map.naver.com/p/search/' + encodeURIComponent(mapQuery);
                map.target = '_blank';
                map.rel = 'noopener noreferrer';
                map.textContent = '위치 보기 ↗';
                map.setAttribute('aria-label', `위치 보기, 네이버 지도에서 ${mapQuery} 검색`);
                map.title = mapQuery;
            } else {
                map.textContent = '위치 미확인';
            }
            actions.append(map);
            if (!mapQuery && locationSearchUrl(notice, 'news')) {
                const search = document.createElement('button');
                search.type = 'button';
                search.textContent = '근거로 위치 찾기';
                search.onclick = () => openLocationSearch(notice);
                actions.append(search);
            }
        }
        if (reviewEnabled && session && activeRole && notice.id && noticeBranch(notice) === '기타') {
            const select = document.createElement('select');
            select.setAttribute('aria-label', `관할 지정, ${notice.title}`);
            select.replaceChildren(new Option('관할 선택', ''), ...branches.map((branch) => new Option(branchLabel(branch), branch)));
            const save = document.createElement('button');
            save.type = 'button';
            save.textContent = '관할 지정';
            save.disabled = true;
            select.onchange = () => { save.disabled = !select.value; };
            const status = document.createElement('span');
            status.setAttribute('role', 'status');
            save.onclick = async () => {
                const token = session;
                const branch = select.value;
                save.disabled = true;
                select.disabled = true;
                try {
                    await rpc('claim_notice_branch', { target_id: notice.id, new_branch: branch }, token);
                } catch (error) {
                    if (session !== token) return;
                    if (error.status === 409) {
                        await load().catch(() => {});
                        el('status').textContent = '다른 사용자가 먼저 지정했습니다.';
                        return;
                    }
                    status.textContent = error.status === 404
                        ? '관할 지정 기능의 운영 설정을 확인해 주세요.'
                        : '관할 지정을 저장하지 못했습니다. 다시 시도해 주세요.';
                    select.disabled = false;
                    save.disabled = false;
                    return;
                }
                if (session !== token) return;
                el('status').textContent = `${notice.title}의 관할을 ${branchLabel(branch)}(으)로 지정했습니다.`;
                await load().catch(() => {
                    status.textContent = '저장했습니다. 목록을 새로고침해 주세요.';
                });
            };
            actions.append(select, save, status);
        }
        if (reviewEnabled && session && activeRole && notice.id && (!branches.includes(activeGroup) || noticeBranch(notice) === activeGroup)) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'review-action';
            button.dataset.noticeId = notice.id;
            reviewButtons.set(notice.id, button);
            button.textContent = '영업 검토';
            button.onclick = () => openReview(notice);
            actions.append(button);
        }
        if (group.length > 1) {
            const copies = document.createElement('details');
            const heading = document.createElement('summary');
            heading.textContent = '같은 고시의 다른 원문·검토 기록';
            copies.append(heading);
            for (const copy of group) {
                if (copy === notice) continue;
                const line = document.createElement('p');
                const link = document.createElement('a');
                link.href = copy.url;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                link.textContent = copy.source + ' 원문';
                line.append(link);
                if (reviewEnabled && session && activeRole && copy.id && (!branches.includes(activeGroup) || noticeBranch(copy) === activeGroup)) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'review-action';
                    button.dataset.noticeId = copy.id;
                    button.textContent = '영업 검토';
                    button.onclick = () => openReview(copy);
                    line.append(' ', button);
                }
                copies.append(line);
            }
            row.append(copies);
        }
        return row;
    }));
    void loadReviewMarkers(reviewButtons, session);
}

async function load() {
    const token = session;
    const { role, group, snapshot } = await rpc('read', {}, token);
    if (typeof token === 'string' && role !== 'master') throw new Error('Administrator access required');
    if (token !== session) return;
    const version = snapshot?.updated_at ?? null;
    const accessChanged = role !== activeRole || group !== activeGroup;
    activeRole = role;
    activeGroup = group;
    if (accessChanged) selectedBranch = branches.includes(group) ? group : '';
    if (version !== snapshotVersion || accessChanged) {
        snapshotVersion = version;
        notices = [...(snapshot?.notices || [])].sort((left, right) =>
            (right.date || '').localeCompare(left.date || ''));
        el('summary').textContent = snapshot
            ? `자료 반영 ${new Date(version).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })} · 저장 공고 ${notices.length}건`
            : '반영된 공고가 없습니다.';
        updateFilters();
        renderNotices();
    }
    el('open-management').hidden = role !== 'master';
    if (role !== 'master') el('management').close();
    if (token !== session) return;
    el('login').hidden = true;
    el('dashboard').hidden = false;
    void loadReviewedNotices(token);
}

async function openReview(notice) {
    if (!reviewEnabled) return;
    const token = session;
    const dialog = el('review-dialog');
    if (dialog.open || !token || !activeRole) return;
    const current = { id: notice.id, token, revision: 0, legacy: false, submissionId: null };
    review = current;
    el('review-notice').textContent = notice.title;
    el('review-status').textContent = '기록을 불러오는 중입니다.';
    el('review-save').disabled = true;
    el('review-form').reset();
    el('review-entries').replaceChildren();
    el('review-count').textContent = '';
    dialog.showModal();
    try {
        const entries = await reviewRequest('manage_review', { target_id: notice.id, operation: 'read' }, token);
        if (current === review && token === session && renderReviewEntries(entries) > 0) markCurrentReview(notice.id);
    } catch (error) {
        if (current !== review || token !== session) return;
        if (error.status !== 404) {
            el('review-status').textContent = '기록을 불러오지 못했습니다. 공고 관할과 접속권을 확인하세요.';
            return;
        }
        try {
            const entries = await rpc('review_entries', { target_id: notice.id }, token);
            if (current !== review || token !== session) return;
            current.usePreviousReviewApi = true;
            if (renderReviewEntries(entries) > 0) markCurrentReview(notice.id);
            return;
        } catch (fallbackError) {
            if (current !== review || token !== session) return;
            if (fallbackError.status !== 404 || typeof token !== 'string') {
                el('review-status').textContent = '기록을 불러오지 못했습니다. 공고 관할과 접속권을 확인하세요.';
                return;
            }
        }
        current.legacy = true;
        try {
            const record = await rpc('review', { target_id: notice.id }, token);
            if (current !== review || token !== session) return;
            current.revision = record?.revision ?? 0;
            el('review-stage').value = record?.stage ?? '미검토';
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
    el('review-entries').replaceChildren(...entries.map(({ id, stage, due, task }) => {
        const row = document.createElement('li');
        row.textContent = [stage, due, task].filter(Boolean).join(' · ').replace(/\s+/g, ' ');
        if (id) {
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.textContent = '삭제';
            remove.onclick = async () => {
                const current = review;
                if (!current || !window.confirm('이 영업 검토 기록을 삭제하시겠습니까?')) return;
                remove.disabled = true;
                try {
                    const data = await reviewRequest('manage_review', {
                        target_id: current.id, operation: 'delete', record_id: id,
                    }, current.token);
                    if (current !== review || current.token !== session) return;
                    renderReviewEntries(data);
                    el('review-status').textContent = '검토 기록을 삭제했습니다.';
                    renderNotices();
                    void loadReviewedNotices();
                } catch {
                    if (current === review) el('review-status').textContent = '검토를 삭제하지 못했습니다. 다시 열어 확인해 주세요.';
                    remove.disabled = false;
                }
            };
            row.append(' ', remove);
        }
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
    if (!reviewEnabled || !current || current.token !== session) return;
    const save = el('review-save');
    save.disabled = true;
    try {
        const entry = {
            target_id: current.id,
            new_stage: el('review-stage').value,
            new_memo: '',
            new_due: el('review-due').value || null,
            new_task: el('review-task').value.trim(),
        };
        if (current.legacy) {
            const record = await rpc('save_review', { ...entry, base_revision: current.revision }, current.token);
            if (review !== current) return;
            current.revision = record.revision;
            markCurrentReview(current.id);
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
        const entries = current.usePreviousReviewApi
            ? await rpc('append_review', { ...entry, submission_id: current.submissionId }, current.token)
            : await reviewRequest('manage_review', {
                target_id: current.id, operation: 'append', fields: entry, submission_id: current.submissionId,
            }, current.token);
        if (review !== current) return;
        current.submissionId = null;
        markCurrentReview(current.id);
        void loadReviewedNotices();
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

const readerDomain = '@lx.or.kr';
const readerIdPattern = /^[a-z0-9._+-]+$/;

el('master-login').onclick = () => {
    if (pendingAdminSession) {
        el('admin-new-password').focus();
        return;
    }
    const form = el('admin-send');
    form.hidden = !form.hidden;
    el('master-login').setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) el('email').focus();
};

el('send').onsubmit = async (event) => {
    event.preventDefault();
    if (!emailViewEnabled) return;
    const id = el('reader-login').value.trim().toLowerCase();
    if (!readerIdPattern.test(id)) {
        el('status').textContent = '@lx.or.kr을 뺀 승인 아이디를 입력하세요.';
        return;
    }
    const reader = { email: id + readerDomain };
    session = reader;
    try {
        await load();
        if (session === reader) el('status').textContent = '';
    } catch (error) {
        if (session === reader) {
            clear(error.status === 401 || error.status === 403
                ? '승인 목록에 등록된 아이디를 입력하세요.'
                : '공고 조회에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.', false);
        }
    }
};

let pendingAdminSession;

function showPasswordChange(result) {
    pendingAdminSession = result;
    el('admin-send').hidden = true;
    el('master-login').setAttribute('aria-expanded', 'false');
    el('admin-password-change').hidden = false;
    el('admin-new-password').focus();
    el('status').textContent = '';
}

function closePasswordChange() {
    pendingAdminSession = undefined;
    el('admin-password-change').reset();
    el('admin-password-change').hidden = true;
    el('admin-send').hidden = false;
    el('master-login').setAttribute('aria-expanded', 'true');
}

async function acceptAdminSession(token, expiresAt) {
    session = token;
    await load();
    if (session !== token) return;
    if (expiresAt > Date.now()) remember(token, expiresAt);
    el('status').textContent = '';
}

el('admin-send').onsubmit = async (event) => {
    event.preventDefault();
    const submit = el('admin-send').querySelector('button[type="submit"]');
    if (submit.disabled) return;
    const email = el('email').value.trim().toLowerCase();
    const password = el('admin-password').value;
    submit.disabled = true;
    try {
        const result = await request('/auth/v1/token?grant_type=password', { email, password });
        const token = result.access_token;
        const expiresAt = Date.now() + result.expires_in * 1000;
        const state = await rpc('admin_password_state', {}, token);
        if (state === 'change_required') {
            showPasswordChange({ email, token, expiresAt });
        } else if (state === 'ready') {
            await acceptAdminSession(token, expiresAt);
        } else {
            throw new Error('Administrator access required');
        }
    } catch (error) {
        clear(error.status >= 500 || error.status === undefined && error instanceof TypeError
            ? '관리자 로그인에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.'
            : '관리자 이메일, 비밀번호, 등록 상태를 확인해 주세요.', false);
    } finally {
        el('admin-password').value = '';
        submit.disabled = false;
    }
};

el('admin-change-cancel').onclick = () => {
    closePasswordChange();
    el('status').textContent = '';
};

el('admin-keep-password').onclick = async () => {
    const current = pendingAdminSession;
    if (!current) return;
    const buttons = el('admin-password-change').querySelectorAll('button');
    for (const button of buttons) button.disabled = true;
    try {
        await rpc('confirm_admin_password', {}, current.token);
        await acceptAdminSession(current.token, current.expiresAt);
        closePasswordChange();
    } catch (error) {
        if (error.status === 401 || current.expiresAt <= Date.now()) {
            closePasswordChange();
            clear('로그인 시간이 만료되었습니다. 관리자 이메일과 비밀번호를 다시 입력해 주세요.', false);
        } else {
            el('status').textContent = '관리자 화면을 열 수 없습니다. 잠시 후 다시 시도해 주세요.';
        }
    } finally {
        for (const button of buttons) button.disabled = false;
    }
};

el('admin-password-change').onsubmit = async (event) => {
    event.preventDefault();
    const current = pendingAdminSession;
    const password = el('admin-new-password').value;
    if (!current) return;
    if (!/^[0-9]{8,}$/.test(password)) {
        el('status').textContent = '새 비밀번호를 숫자 8자리 이상으로 입력해 주세요.';
        return;
    }
    if (password !== el('admin-repeat-password').value) {
        el('status').textContent = '새 비밀번호와 확인 값이 일치해야 합니다.';
        return;
    }
    const buttons = el('admin-password-change').querySelectorAll('button');
    for (const button of buttons) button.disabled = true;
    let changed = false;
    try {
        let token = current.token;
        let expiresAt = current.expiresAt;
        try {
            await request('/auth/v1/user', { password }, token, 'PUT');
            changed = true;
        } catch (error) {
            if (error.code !== 'same_password') throw error;
            await rpc('confirm_admin_password', {}, token);
        }
        if (changed) {
            const result = await request('/auth/v1/token?grant_type=password', { email: current.email, password });
            token = result.access_token;
            expiresAt = Date.now() + result.expires_in * 1000;
        }
        await acceptAdminSession(token, expiresAt);
        closePasswordChange();
    } catch (error) {
        if (changed || error.status === 401 || current.expiresAt <= Date.now()) {
            closePasswordChange();
            clear(changed
                ? '새 비밀번호가 저장됐습니다. 새 비밀번호로 다시 로그인해 주세요.'
                : '로그인 시간이 만료되었습니다. 관리자 이메일과 비밀번호를 다시 입력해 주세요.', false);
        } else {
            el('status').textContent = '비밀번호를 저장할 수 없습니다. 잠시 후 다시 시도해 주세요.';
        }
    } finally {
        for (const button of buttons) button.disabled = false;
    }
};

async function restoreAdminSession() {
    const url = new URL(location.href);
    const hash = new URLSearchParams(url.hash.slice(1));
    if (['access_token', 'lv2_confirm', 'error', 'error_code'].some((key) => hash.has(key) || url.searchParams.has(key))) {
        for (const key of ['error', 'error_code', 'error_description', 'access_token', 'lv2_confirm']) url.searchParams.delete(key);
        history.replaceState(null, '', url.pathname + url.search);
    }
    const token = rememberedSession();
    if (!token) return;
    try {
        await acceptAdminSession(token, 0);
    } catch {
        if (session === token) clear('');
    }
}

void restoreAdminSession();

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
    const id = el('reader').value.trim().toLowerCase();
    if (!readerIdPattern.test(id)) return;
    if (await changeReader(id + readerDomain, true, el('reader-group').value)) {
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
        } else {
            void loadReviewedNotices(token);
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
