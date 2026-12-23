import test from 'node:test';
import assert from 'node:assert/strict';
import {
    collectAvailableZones,
    buildOccupiedDomainsMap,
    splitPastedInputForZones,
    validateDomainDraft,
} from '../src/utils/domainForm.js';

test('collectAvailableZones merges status zones, dns-zones API, and falls back to system domains', () => {
    const z1 = collectAvailableZones(
        { available_zones: ['merch-tu.ru'] },
        [{ name: 'byteburners.ru', is_active: true }, { name: 'disabled.ru', is_active: false }],
    );
    assert.deepEqual(z1, ['byteburners.ru', 'merch-tu.ru']);

    const zFallback = collectAvailableZones(
        {
            available_zones: [],
            system_services: [
                { key: 'panel_domain', domain: 'home.merch-tu.ru' },
                { key: 'mail_domain', domain: 'mail.merch-tu.ru' },
            ],
        },
        [],
    );
    assert.deepEqual(zFallback, ['merch-tu.ru']);
});

test('splitPastedInputForZones extracts prefix and selects matching zone on paste', () => {
    const zones = ['merch-tu.ru', 'dev.merch-tu.ru', 'byteburners.ru'];
    assert.deepEqual(
        splitPastedInputForZones('https://grafana.merch-tu.ru/login', 'byteburners.ru', zones),
        { prefix: 'grafana', zone: 'merch-tu.ru' },
    );
    assert.deepEqual(
        splitPastedInputForZones('api.dev.merch-tu.ru', 'merch-tu.ru', zones),
        { prefix: 'api', zone: 'dev.merch-tu.ru' },
    );
    assert.deepEqual(
        splitPastedInputForZones('merch-tu.ru', 'byteburners.ru', zones),
        { prefix: '@', zone: 'merch-tu.ru' },
    );
});

test('validateDomainDraft blocks foreign domains and duplicate system or client domains', () => {
    const zones = ['merch-tu.ru'];
    const occupied = buildOccupiedDomainsMap(
        [{ domain: 'app.merch-tu.ru' }],
        {
            system_services: [
                { key: 'panel_domain', label: 'панель управления', domain: 'home.merch-tu.ru' },
            ],
            occupied_domains: ['taken.merch-tu.ru'],
        },
    );

    // Valid new subdomain
    const ok = validateDomainDraft('vm1', 'merch-tu.ru', zones, occupied);
    assert.equal(ok.valid, true);
    assert.equal(ok.fullDomain, 'vm1.merch-tu.ru');
    assert.equal(ok.error, '');

    // Valid root @
    const rootOk = validateDomainDraft('@', 'merch-tu.ru', zones, occupied);
    assert.equal(rootOk.valid, true);
    assert.equal(rootOk.fullDomain, 'merch-tu.ru');

    // Foreign domain pasted into prefix is rejected
    for (const foreign of ['app.example.com', 'evil.ru', 'myvm.local', 'foo.bar.net']) {
        const res = validateDomainDraft(foreign, 'merch-tu.ru', zones, occupied);
        assert.equal(res.valid, false, foreign);
        assert.equal(res.isForeign, true, foreign);
        assert.match(res.error, /сторонний домен/);
    }

    // Invalid zone is rejected
    const badZone = validateDomainDraft('vm1', 'example.com', zones, occupied);
    assert.equal(badZone.valid, false);
    assert.equal(badZone.isForeign, true);

    // Duplicate client domain is rejected
    const dupClient = validateDomainDraft('app', 'merch-tu.ru', zones, occupied);
    assert.equal(dupClient.valid, false);
    assert.equal(dupClient.isDuplicate, true);
    assert.match(dupClient.error, /уже добавлен/);

    // Duplicate system domain is rejected
    const dupSys = validateDomainDraft('home', 'merch-tu.ru', zones, occupied);
    assert.equal(dupSys.valid, false);
    assert.equal(dupSys.isDuplicate, true);
    assert.match(dupSys.error, /служебным сервисом/);

    // Duplicate from occupied_domains (another user's domain) is rejected
    const dupOther = validateDomainDraft('taken', 'merch-tu.ru', zones, occupied);
    assert.equal(dupOther.valid, false);
    assert.equal(dupOther.isDuplicate, true);
});
