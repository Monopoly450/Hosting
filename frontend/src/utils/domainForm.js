const DNS_LABEL_RE = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/i;

const FOREIGN_TLD_SET = new Set([
    'ru', 'com', 'net', 'org', 'io', 'su', 'by', 'kz', 'ua', 'uz', 'am', 'ge',
    'az', 'md', 'kg', 'tj', 'tm', 'рф', 'xn--p1ai', 'info', 'biz', 'me', 'co',
    'uk', 'de', 'fr', 'eu', 'us', 'ca', 'nl', 'pl', 'cz', 'ch', 'at', 'it',
    'es', 'pt', 'se', 'no', 'fi', 'dk', 'jp', 'cn', 'in', 'br', 'au', 'xyz',
    'site', 'online', 'store', 'tech', 'space', 'fun', 'club', 'top', 'pro',
    'cloud', 'host', 'hosting', 'local', 'lan', 'internal', 'localhost',
    'test', 'invalid', 'example',
]);

export function normalizeDomainName(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw
        .trim()
        .replace(/^https?:\/\//i, '')
        .split(/[/?#]/)[0]
        .trim()
        .replace(/\.+$/, '')
        .toLowerCase();
}

export function collectAvailableZones(status, dnsZones = []) {
    const set = new Set();

    for (const z of (status?.available_zones || [])) {
        const clean = normalizeDomainName(z);
        if (clean && clean.includes('.')) set.add(clean);
    }

    for (const item of (dnsZones || [])) {
        if (!item || item.is_active === false) continue;
        const clean = normalizeDomainName(typeof item === 'string' ? item : item.name);
        if (clean && clean.includes('.')) set.add(clean);
    }

    if (set.size === 0) {
        for (const svc of (status?.system_services || [])) {
            const clean = normalizeDomainName(svc?.domain);
            const parts = clean.split('.').filter(Boolean);
            if (parts.length >= 3) {
                set.add(parts.slice(1).join('.'));
            }
        }
    }

    return Array.from(set).sort((a, b) => a.localeCompare(b));
}

export function buildOccupiedDomainsMap(domains = [], status = null) {
    const map = new Map();

    for (const svc of (status?.system_services || [])) {
        const clean = normalizeDomainName(svc?.domain);
        if (clean) {
            const label = svc?.label ? ` (${svc.label})` : '';
            map.set(clean, `уже используется служебным сервисом${label}`);
        }
    }

    for (const d of (domains || [])) {
        const clean = normalizeDomainName(typeof d === 'string' ? d : d?.domain);
        if (clean && !map.has(clean)) {
            map.set(clean, 'уже добавлен');
        }
    }

    for (const raw of (status?.occupied_domains || [])) {
        const clean = normalizeDomainName(raw);
        if (clean && !map.has(clean)) {
            map.set(clean, 'уже добавлен');
        }
    }

    return map;
}

export function splitPastedInputForZones(rawInput, currentZone = '', availableZones = []) {
    const rawStr = typeof rawInput === 'string' ? rawInput : '';
    const hadProto = /^https?:\/\//i.test(rawStr.trim());
    const stripped = hadProto
        ? rawStr.trim().replace(/^https?:\/\//i, '').split(/[/?#]/)[0]
        : rawStr.replace(/^\s+/, '');
    const normalized = normalizeDomainName(stripped);

    if (normalized && availableZones.length > 0) {
        const byLongest = [...availableZones].sort((a, b) => b.length - a.length);
        for (const z of byLongest) {
            if (normalized === z) {
                return { prefix: '@', zone: z };
            }
            if (normalized.endsWith('.' + z)) {
                const sub = normalized.slice(0, -(z.length + 1));
                return { prefix: sub || '@', zone: z };
            }
        }
    }

    const fallbackZone =
        currentZone && availableZones.includes(currentZone)
            ? currentZone
            : (availableZones[0] || '');
    return { prefix: stripped, zone: fallbackZone };
}

export function validateDomainDraft(subPrefix, selectedZone, availableZones = [], occupiedMap = new Map()) {
    if (!Array.isArray(availableZones) || availableZones.length === 0) {
        return {
            valid: false,
            fullDomain: '',
            error: 'Нет подключённых доменных зон. Сначала добавьте зону во вкладке «DNS-зоны» или укажите API-токен DNS-провайдера.',
            isDuplicate: false,
            isForeign: false,
        };
    }

    const zone = normalizeDomainName(selectedZone);
    if (!zone || !availableZones.includes(zone)) {
        return {
            valid: false,
            fullDomain: '',
            error: 'Выберите доступную доменную зону из списка.',
            isDuplicate: false,
            isForeign: true,
        };
    }

    const trimmed = (subPrefix || '').trim().replace(/\.+$/, '');
    if (!trimmed) {
        return {
            valid: false,
            fullDomain: '',
            error: '',
            isDuplicate: false,
            isForeign: false,
        };
    }

    const lowerSub = trimmed.toLowerCase();
    let fullDomain = '';

    if (lowerSub === '@') {
        fullDomain = zone;
    } else {
        if (lowerSub.includes('.')) {
            const parts = lowerSub.split('.');
            const lastLabel = parts[parts.length - 1] || '';
            if (FOREIGN_TLD_SET.has(lastLabel)) {
                return {
                    valid: false,
                    fullDomain: '',
                    error: `Нельзя указать сторонний домен «${lowerSub}» — доступны только зоны: ${availableZones.join(', ')}. Введите только имя поддомена (например, app).`,
                    isDuplicate: false,
                    isForeign: true,
                };
            }
        }

        const labels = lowerSub.split('.');
        if (labels.some(lbl => !lbl || !DNS_LABEL_RE.test(lbl))) {
            return {
                valid: false,
                fullDomain: '',
                error: 'Имя поддомена может содержать только латинские буквы, цифры и дефис (либо @ для корня домена).',
                isDuplicate: false,
                isForeign: false,
            };
        }

        fullDomain = `${lowerSub}.${zone}`;
        if (fullDomain.length > 253) {
            return {
                valid: false,
                fullDomain: '',
                error: 'Слишком длинное доменное имя (максимум 253 символа).',
                isDuplicate: false,
                isForeign: false,
            };
        }
    }

    if (occupiedMap && occupiedMap.has(fullDomain)) {
        const reason = occupiedMap.get(fullDomain);
        return {
            valid: false,
            fullDomain,
            error: `Домен ${fullDomain} ${reason}. Укажите другое имя.`,
            isDuplicate: true,
            isForeign: false,
        };
    }

    return {
        valid: true,
        fullDomain,
        error: '',
        isDuplicate: false,
        isForeign: false,
    };
}
