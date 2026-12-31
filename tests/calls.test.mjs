import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { calls } from "../app/calls-data.ts";
import { readHit30Statuses, observedHit30Status } from "../app/hit30-status.mjs";
import { realStatus, nextDeadline, matchesSector, matchesSearch, stale, mergeCalls, validateFeed, unreviewedAnnouncements } from "../app/call-utils.ts";
import { parseResult, reconcile, collect, migrateLegacy } from "../scripts/update-live-calls.mjs";
import { verificationCoverage } from "../app/verification-utils.ts";
import { matchesAudience } from "../app/audience-utils.ts";
import { enverAnnouncementLinks, isNationalFundingCandidate, nationalAnnouncementKey } from "../app/national-announcements.mjs";
import { energyArchiveLinks, energyArchivePages, fetchEnver } from "../scripts/etkb-announcements.mjs";
import { extractTkdkCallLinks } from "../scripts/tkdk-calls.mjs";
const now = Date.parse("2026-09-09T12:00:00Z");
const base = { ...calls.find(c => c.id === "tubitak-1501-2026-2") };
test("HIT-30 accepts only confirmed official call cards and does not treat TIDIP as a grant call", () => {
  const card = (area, title, rest = "") => `<a href="/cagrilar#area${area}"><div><h3><b>${title}</b></h3>${rest}</div></a>`;
  const hit30Statuses = readHit30Statuses(card(1, "HIT-Electric Vehicles") + card(2, "HIT-Battery", "<p>This call has ended.</p>") +
    card(5, "HIT-R&#xFC;zg&#xE2;r", "<p>Pending update</p>"));
  assert.deepEqual(hit30Statuses, {vehicles:"open", battery:"archived", wind:"unknown"});
  assert.equal(readHit30Statuses(card(1,"Different Call")).vehicles,"unknown");
  assert.equal(readHit30Statuses(card(1,"HIT-Electric Vehicles").repeat(2)).vehicles,"unknown");
  const date = Date.parse("2026-11-06T19:00:00Z");
  const checked = {hit30Statuses, ok:true, checkedAt:new Date(date).toISOString()};
  const vehicles = calls.find(c => c.hit30Topic === "vehicles");
  const battery = calls.find(c => c.hit30Topic === "battery");
  const open = {...vehicles,status:observedHit30Status(checked,"vehicles",date),hit30CheckedAt:checked.checkedAt};
  assert.equal(realStatus(open,date),"open");
  assert.equal(realStatus(open,date + 49 * 3600000),"unknown");
  assert.equal(observedHit30Status(checked,"vehicles",date + 49 * 3600000),"unknown");
  assert.equal(observedHit30Status({...checked,ok:false},"vehicles",date),"unknown");
  assert.equal(realStatus({...battery,status:observedHit30Status(checked,"battery",date)},date),"archived");
  assert.match(battery.applicants,/2 milyar TL.*5 GWh/);
  assert.match(battery.fundingAmount,/4,5 milyar ABD doları.*şirket başına tutar.*değildir/);
  const tidip = calls.find(c => c.id === "sanayi-tidip-programme");
  assert.equal(realStatus(tidip,date),"unknown");
  assert.equal(matchesAudience(tidip,"Özel sektör"),true);
  assert.match(tidip.fundingAmount,/doğrudan finansman sağlamaz/);
});
test("public SAVTAG announcements verify firm applications without inventing restricted budget or scale", async () => {
  const data = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const ids = ["tubitak-1007-balistik-kiyafet-2026", "tubitak-1007-aromatik-poliamid-2026", "tubitak-1007-alternatif-haberlesme-2026"];
  const reviewed = ids.map(id => ({...calls.find(c => c.id === id), ...data[id]}));
  for (const [i, c] of reviewed.entries()) {
    assert.equal(matchesAudience(c, "Özel sektör"), true);
    assert.equal(matchesAudience(c, "Kamu kurum / kuruluşu"), false);
    assert.deepEqual(verificationCoverage(c).pendingFields, ["companyScale", "fundingAmount"]);
    assert.match(c.application, /II\. Aşama.*elden teslim/);
    assert.equal(c.deadline, `2026-12-${i === 2 ? 14 : 16}T17:00:00+03:00`);
    assert.equal(realStatus(c, Date.parse(c.deadline)), "archived");
  }
  assert.match(reviewed[2].applicants, /Tesis Güvenlik Belgesi/);
  const feed = JSON.parse(await readFile(new URL("../public/national-calls.json", import.meta.url), "utf8"));
  const discovered = unreviewedAnnouncements(reviewed, feed.calls);
  assert.ok(discovered.every(c => !reviewed.some(r => r.sourceUrl === c.sourceUrl)));
});
test("Clean Industrial Deal confirms Turkish consortium participation without assuming Turkish site eligibility", async () => {
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  for (const [suffix, budget] of [["01", 125], ["02", 140]]) {
    const code = `HORIZON-CID-2027-01-${suffix}`;
    const c = calls.find(c => c.code === code);
    const feed = {calls:[{identifier:code, sourceKind:"topic", sourceCheckedAt:"2026-11-06T18:00:00Z", startDate:"2027-01-12T00:00:00.000Z", deadline:"2027-09-15T00:00:00.000Z"}]};
    const rows = mergeCalls([c], feed, Date.parse("2026-11-06T18:30:00Z"));
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.status, "upcoming");
    assert.equal(row.deadline, "2027-09-15T18:00:00+03:00");
    assert.equal(verificationCoverage({...row, ...reviews[c.id]}).complete, true);
    assert.equal(matchesAudience(row, "Özel sektör"), true);
    assert.match(row.applicants, /Türkiye.*üç bağımsız.*Çin/);
    assert.match(row.notice, /Türkiye’deki.*teyit/);
    assert.match(row.fundingAmount, new RegExp(`${budget} milyon`));
    assert.match(row.supportRate, /%70/);
  }
});
test("all eleven single-stage Cluster 4 industry topics are verified without treating services as direct SME grants", async () => {
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const ids = ["02", "03", "06", "08", "16", "17", "22", "42", "47", "49", "50"];
  const byTopic = Object.fromEntries(ids.map(id => {
    const code = `HORIZON-CL4-2027-01-MAT-PROD-${id}`;
    const c = calls.find(c => c.code === code);
    const reviewed = {...c,...reviews[c.id]};
    assert.equal(verificationCoverage(reviewed).complete, true);
    assert.equal(reviewed.deadline, "2027-02-02T19:00:00+03:00");
    assert.equal(reviewed.reviewedPortalIdentifier, code);
    return [id,reviewed];
  }));
  assert.match(byTopic["49"].fundingAmount, /yaklaşık 200\.000 €.*kesin tavan değildir/);
  assert.match(byTopic["49"].application, /10 sayfa.*taahhüt mektubu/);
  assert.match(byTopic["47"].fundingAmount, /firma başına destek değildir/);
  assert.match(byTopic["47"].notice, /doğrudan nakit hibe açıklamıyor/);
  assert.equal(matchesAudience(byTopic["50"], "Özel sektör"), false);
  assert.equal(matchesAudience(byTopic["50"], "TTO / Arayüz kuruluşu"), true);
  assert.match(byTopic["17"].applicants, /doğrudan ya da dolaylı kontrol/);
});
test("industrial fast-track RIA calls have a firm funding cap and six-participant limit", async () => {
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  for (const id of ["horizon-fast-track-industry-2027", "horizon-fast-track-chemicals-2027"]) {
    const c = {...calls.find(c => c.id === id), ...reviews[id]};
    assert.equal(verificationCoverage(c).complete, true);
    assert.equal(matchesAudience(c, "Özel sektör"), true);
    assert.equal(c.deadline, "2027-02-02T19:00:00+03:00");
    assert.match(c.calendarSourceUrl, /horizon-cl4-2027-06/);
    assert.match(c.applicants, /en fazla 6 bağımsız/);
    assert.match(c.fundingAmount, /en fazla 2,5 milyon €/);
    assert.equal(c.fundingType, "Uygun maliyet esaslı hibe (RIA)");
    assert.match(c.supportRate, /%100/);
    assert.doesNotMatch(c.application, /3 sayfa/);
  }
});
test("industrial material topics distinguish country/control eligibility, EU pilot location and actual costs", async () => {
  const ids = ["horizon-critical-material-substitution-2027", "horizon-raw-material-processing-2027", "horizon-key-products-manufacturing-2027"];
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const [substitute, process, manufacturing] = ids.map(id => ({...calls.find(c => c.id === id), ...reviews[id]}));
  for (const call of [substitute, process, manufacturing]) {
    const now = Date.parse("2026-11-06T18:00:00Z");
    const feed = {calls:[{identifier:call.code, sourceKind:"topic", sourceCheckedAt:"2026-11-06T17:00:00Z", startDate:"2026-10-13T00:00:00.000Z", deadline:"2027-02-02T00:00:00.000Z"}]};
    const rows = mergeCalls([call], feed, now);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "open");
    assert.equal(verificationCoverage(rows[0]).complete, true);
    assert.equal(matchesAudience(rows[0], "Özel sektör"), true);
    assert.equal(rows[0].deadline, "2027-02-02T19:00:00+03:00");
    assert.equal(call.fundingType, "Uygun maliyet esaslı hibe (IA)");
    assert.match(call.supportRate, /en fazla %70/);
  }
  assert.match(substitute.applicants, /OECD.*doğrudan ya da dolaylı kontrol/);
  assert.match(substitute.applicants, /Katılım izni tek başına AB finansmanı hakkı vermez/);
  assert.match(process.notice, /pilot tesis AB’de olmalı/);
  assert.match(manufacturing.applicants, /Çin’in.*doğrudan ya da dolaylı kontrol/);
  assert.match(manufacturing.notice, /batarya üretimi kapsam dışı/);
});
test("process heat uses the corrected IA rate and tracks stage dates separately", async () => {
  const id = "horizon-industrial-renewable-energy-2027";
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const c = {...calls.find(c => c.id === id), ...reviews[id]};
  const now = Date.parse("2026-11-06T18:00:00Z");
  const row = {identifier:c.code, sourceKind:"topic", startDate:"2026-10-13T00:00:00.000Z", sourceCheckedAt:"2026-11-06T12:00:00Z"};
  const first = "2027-02-02T00:00:00.000Z";
  const second = "2027-09-02T00:00:00.000Z";
  const merge = deadlines => mergeCalls([c], {calls:[{...row,deadlines}]}, now);
  const [normal] = merge([second, first]);
  assert.equal(merge([first, second]).length, 1);
  assert.equal(normal.status, "open");
  assert.equal(verificationCoverage(normal).complete, true);
  assert.match(normal.fundingType, /IA/);
  assert.match(normal.supportRate, /en fazla %70/);
  assert.match(normal.application, /Kör değerlendirme/);
  assert.equal(realStatus(normal, Date.parse("2027-02-02T16:00:00Z")), "archived");
  assert.equal(Date.parse(normal.followUpStages[0].portalDeadline), Date.parse("2027-09-02T15:00:00Z"));
  assert.match(normal.followUpStages[0].access, /davet edilen/);
  const [changedFirst] = merge(["2027-02-04T00:00:00.000Z", second]);
  assert.equal(changedFirst.status, "unknown");
  assert.equal(changedFirst.verificationIssues[0].field, "deadline");
  const [changedSecond] = merge([first, "2027-09-02T16:00:00Z"]);
  assert.equal(changedSecond.status, "open");
  assert.equal(changedSecond.verificationIssues[0].field, "followUpStages");
  assert.equal(merge([second])[0].verificationIssues, undefined);
});
test("verified circular industry topics replace portal rows without confusing the textile subgrant", async () => {
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const specs = [["03", "horizon-remanufacturing-2027", "RIA"], ["06", "horizon-circular-advanced-materials-2027", "RIA"], ["08", "horizon-textile-circularity-2027", "IA"]];
  const close = Date.parse("2027-02-02T19:00:00+03:00");
  for (const [topic, id, action] of specs) {
    const code = `HORIZON-CL4-2027-01-MAT-PROD-${topic}`;
    const reviewed = {...calls.find(c => c.id === id), ...reviews[id]};
    const feed = {calls:[{identifier:code, sourceKind:"topic", startDate:"2026-10-13T00:00:00.000Z", deadline:"2027-02-02T00:00:00.000Z", sourceCheckedAt:"2027-02-02T12:00:00Z"}]};
    const result = mergeCalls([reviewed], feed, close - 1);
    assert.equal(result.length, 1);
    const [call] = result;
    assert.equal(call.code, code);
    assert.equal(call.openDate, "2026-10-13");
    assert.equal(Date.parse(call.deadline), close);
    assert.equal(call.status, "open");
    assert.equal(realStatus(call, close), "archived");
    assert.equal(matchesAudience(call, "Özel sektör"), true);
    assert.equal(verificationCoverage(call).complete, true);
    assert.equal(call.fundingType, `Götürü hibe (${action})`);
    if (topic === "08") {
      assert.match(call.fundingAmount, /4–6 milyon/);
      assert.match(call.notice, /%10–25.*150\.000 €.*açık ayrı bir KOBİ alt çağrısı değildir/);
      assert.match(call.supportRate, /en fazla %70/);
    } else {
      assert.match(call.supportRate, /%100’üne kadar/);
    }
  }
});
test("verified KOSGEB rounds replace their news aliases, not unrelated future announcements", () => {
  const employment = calls.find(c => c.id === "kosgeb-istihdami-koruma-2026-2");
  const competition = calls.find(c => c.id === "kosgeb-kuresel-rekabetcilik-2026-1");
  const employmentNews = {...employment, sourceUrl:"https://kosgeb.gov.tr/site/tr/genel/detay/9471/istihdami-koruma-destek-programinin-kapsami-genisletildi"};
  const competitionNews = {...competition, sourceUrl:"https://kosgeb.gov.tr/site/tr/genel/detay/9476/kobilerin-kuresel-rekabet-gucunu-artiracak-destek-programina-basvurular-basladi"};
  const future = {...employment, sourceUrl:"https://kosgeb.gov.tr/site/tr/genel/detay/9999/istihdami-koruma-yeni-destek-cagrisi"};
  assert.deepEqual(unreviewedAnnouncements([employment, competition], [employmentNews, competitionNews, future]), [future]);
  assert.equal(employment.deadline, "2026-11-30");
});
test("Jordan research call includes firms, distinct national budgets and separate e-signature", async () => {
  const c = calls.find(c => c.id === "tubitak-ncrd-2572-2026");
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  assert.equal(verificationCoverage({...c,...reviews[c.id]}).complete, true);
  assert.equal(matchesAudience(c, "Özel sektör"), true);
  assert.match(c.fundingAmount, /3\.750\.000 TL.*35\.000 Ürdün dinarı/);
  assert.match(c.supportRate, /kabul edilen bütçesinin %100/);
  assert.equal(c.openDate, "2026-10-01");
  assert.equal(realStatus(c, Date.parse("2027-01-01T00:00:00+03:00")), "archived");
  assert.match(c.followUpStages[0].schedule, /8 Ocak 2027/);
});
test("the ministry archive supplements ENVER without duplicating verified calls", async () => {
  const eka = calls.find(c => c.id === "etkb-eka-2026");
  const archive = "https://duyuru.enerji.gov.tr/duyuru-detay?id=30623";
  const rows = energyArchiveLinks(`<a href = 'duyuru-detay?id=30623'><span>Enerji ve Karbon Azaltım Desteği Başvuruları</span></a>
    <a href="https://unknown.example/duyuru-detay?id=30623">Sahte duyuru</a>`, energyArchivePages[0]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0][1], archive);
  const alias = {...eka, sourceUrl:"https://enerjiverimliligi.enerji.gov.tr/Home/DuyuruDetay?id=1125", title:rows[0][2]};
  assert.equal(nationalAnnouncementKey(eka.sourceUrl), nationalAnnouncementKey(alias.sourceUrl));
  assert.deepEqual(unreviewedAnnouncements([eka], [alias]), []);
  assert.equal(isNationalFundingCandidate("2027 Yılı Enerji Verimliliği Destek Bedelleri", "https://duyuru.enerji.gov.tr/duyuru-detay?id=32001"), true);
  assert.equal(isNationalFundingCandidate("Enerji Yöneticisi Sınavı Başvuruları", "https://duyuru.enerji.gov.tr/duyuru-detay?id=32002"), false);
  assert.throws(() => energyArchiveLinks("<h1>Bakım</h1>", energyArchivePages[0]));
  let attempts = 0;
  await fetchEnver(eka.sourceUrl, async () => {
    if (++attempts === 1) throw new TypeError("fetch failed", {cause:{code:"ECONNRESET"}});
    return new Response("[]");
  });
  assert.equal(attempts, 2);
});
test("EKA archive and EPS programme replace their discovery cards without inventing open windows", async () => {
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const records = calls.filter(c => ["etkb-eka-2026", "etkb-eps-2026"].includes(c.id)).map(c=>({...c,...reviews[c.id]}));
  const [eka, eps] = records;
  const today = Date.parse("2026-11-06T12:00:00+03:00");
  assert.equal(realStatus(eka, today), "archived");
  assert.equal(eka.deadline, "2026-09-30");
  assert.match(eka.followUpStages[0].schedule, /Temmuz 2027 sonuna kadar/);
  assert.deepEqual(verificationCoverage(eka).pendingFields, ["supportRate"]);
  assert.equal(realStatus(eps, today), "unknown");
  assert.match(eps.applicants, /enerji hizmet şirketidir \(ESCO\)/);
  assert.equal(matchesAudience(eps, "Kamu kurum / kuruluşu"), false);
  assert.deepEqual(unreviewedAnnouncements(records, records.map(c=>({...c, id:`national-auto-${c.id}`}))), []);
});
test("industrial solar heat keeps firm eligibility, exact closing time and demonstration duration", async () => {
  const call = calls.find(c=>c.id === "horizon-industrial-solar-heat-2027");
  assert.equal(realStatus(call, Date.parse("2026-11-06")), "upcoming");
  assert.equal(matchesAudience(call, "Özel sektör"), true);
  assert.match(call.applicants, /Çin.*doğrudan ya da dolaylı kontrol/);
  assert.match(call.duration, /en az 6 ay/);
  assert.equal(call.deadline, "2027-03-31T18:00:00+03:00");
  assert.equal(realStatus(call, Date.parse(call.deadline) - 1), "open");
  assert.equal(realStatus(call, Date.parse(call.deadline)), "archived");
  const data = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  assert.equal(verificationCoverage({...call,...data[call.id]}).complete, true);
});
test("BATT4EU proposals use the actual-cost IA scheme, and replace the corresponding portal placeholders", async () => {
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  for (const [suffix, contribution] of [["05", "9,4"], ["06", "18,9"]]) {
    const code = `HORIZON-CL5-2027-02-D2-${suffix}`;
    const card = calls.find(c => c.code === code);
    const feed = { calls: [{identifier:code, sourceKind:"topic", startDate:"2026-12-03T00:00:00.000Z", deadline:"2027-03-31T00:00:00.000Z", sourceCheckedAt:"2026-11-06T18:00:00Z"}] };
    const rows = mergeCalls([{...card,...reviews[card.id]}], feed, Date.parse("2026-11-06T18:30:00Z"));
    assert.equal(rows.length,1);
    assert.equal(rows[0].status,"upcoming");
    assert.equal(rows[0].deadline,"2027-03-31T18:00:00+03:00");
    assert.equal(verificationCoverage(rows[0]).complete,true);
    assert.equal(matchesAudience(rows[0],"Özel sektör"),true);
    assert.match(rows[0].fundingType,/Uygun maliyetlere dayalı/);
    assert.ok(rows[0].fundingAmount.includes(`proje başına ${contribution} milyon`));
  }
});
test("verified December energy topics replace portal placeholders and close at 19:00 Türkiye time", async () => {
  const read = name => readFile(new URL(`../public/${name}.json`, import.meta.url), "utf8").then(JSON.parse);
  const reviews = await read("verified-conditions");
  const expected = { "14": "Götürü hibe (IA)", "05": "Uygun maliyet esaslı hibe (IA)", "06": "Götürü hibe (RIA)", "23": "Uygun maliyet esaslı hibe (IA)", "04": "Alıcı konsorsiyumuna hibe (PCP); tedarikçilere ayrı Ar-Ge hizmet sözleşmesi" };
  const close = Date.parse("2026-12-01T19:00:00+03:00");
  const reviewed = calls.map(c => ({ ...c, ...reviews[c.id] }));
  const feed = { calls: Object.keys(expected).map(topic => ({
    identifier: `HORIZON-CL5-2026-11-D3-${topic}`, sourceKind: "topic", deadline: "2026-12-01T00:00:00.000Z",
    startDate: "2026-08-04T00:00:00.000Z", sourceCheckedAt: "2026-11-29T10:00:00.000Z",
  })) };
  const merged = mergeCalls(reviewed, feed, close - 1);
  for (const [topic, type] of Object.entries(expected)) {
    const code = `HORIZON-CL5-2026-11-D3-${topic}`;
    const matches = merged.filter(c => c.code.toUpperCase() === code);
    assert.equal(matches.length, 1);
    const [call] = matches;
    assert.equal(call.status, "open");
    assert.equal(realStatus(call, close + 1), "archived");
    assert.equal(Date.parse(call.deadline), close);
    assert.equal(call.fundingType, type);
    assert.equal(matchesAudience(call, "Özel sektör"), topic !== "04");
    assert.equal(verificationCoverage(call).complete, true);
  }
});
test("a new portal calendar conflict persists without publishing an unconfirmed deadline", () => {
  const call = {...calls.find(c => c.id === "horizon-energy-ai-data-2026"), verifiedFields: ["openDate", "deadline"]};
  const source = {identifier:call.code, sourceKind:"topic", sourceCheckedAt:"2026-11-27T12:00:00Z", startDate:"2026-08-04T00:00:00.000Z"};
  const afterOldDeadline = Date.parse("2026-12-02T00:00:00Z");
  const merge = data => mergeCalls([call], {calls:[{...source,...data}]}, afterOldDeadline)[0];
  const changed = merge({deadline:"2026-12-04T00:00:00.000Z"});
  assert.equal(changed.status, "unknown");
  assert.equal(changed.deadline, call.deadline);
  assert.deepEqual(changed.verificationIssues.map(x => x.field), ["deadline"]);
  assert.match(changed.verificationIssues[0].message, /2026-12-04 \(saat belirtilmemiş\)/);
  assert.equal(merge({deadline:"2026-12-01T15:00:00Z"}).status, "unknown");
  assert.equal(merge({deadline:"2026-12-01T16:00:00Z"}).status, "archived");
  assert.equal(merge({deadline:"2026-12-04T00:00:00.000Z", sourceCheckedAt:"2026-11-01T00:00:00Z"}).status, "archived");
});
test("renewable fuel suppliers are tenderers rather than grant beneficiaries", () => {
  const pcp = calls.find(c => c.id === "horizon-renewable-fuels-pcp-2026");
  assert.equal(matchesAudience(pcp, "Kamu kurum / kuruluşu"), true);
  assert.match(pcp.applicants, /en az ikisi.*kamu alıcısı/);
  assert.match(pcp.notice, /ayrı ihaleye teklif/);
  assert.match(pcp.supportRate, /konsorsiyumunun uygun maliyetlerinin %100/);
  assert.match(pcp.application, /tedarikçi ihalesinin son tarihi değildir/);
  const ai = calls.find(c => c.id === "horizon-energy-ai-data-2026");
  assert.match(ai.notice, /Teklif verilirken ilgili büyük veri kümelerine erişim/);
  assert.match(ai.supportRate, /Kâr amaçlı kuruluşlar için en fazla %70/);
});
test("Karacadağ technical assistance is non-cash; VAP rates do not imply a verified open window", async () => {
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const lookup = id => ({...calls.find(c => c.id === id), ...reviews[id]});
  const technical = lookup("karacadag-agyd-2026");
  assert.equal(matchesAudience(technical, "Özel sektör"), true);
  assert.match(technical.fundingAmount, /300\.000 TL/);
  assert.match(technical.fundingType, /nakit ödeme yapılmaz/);
  assert.equal(realStatus(technical, Date.parse("2026-12-31T23:59:01+03:00")), "archived");
  assert.match(technical.followUpStages[0].schedule, /7 Ocak 2027/);
  assert.equal(verificationCoverage(technical).complete, true);
  const vap = lookup("etkb-vap-2026");
  assert.equal(realStatus(vap, now), "unknown");
  assert.match(vap.fundingAmount, /27\.092\.663 TL/);
  assert.match(vap.supportRate, /2027.*%30.*%25/);
  assert.ok(isNationalFundingCandidate(technical.title, technical.sourceUrl));
  assert.equal(isNationalFundingCandidate("2026 Yılı Teknik Destek Programı Başvuru Sonuçları", "https://www.karacadag.gov.tr/duyuru/27469/basvuru-sonuclari/"), false);
  assert.ok(isNationalFundingCandidate("Enerji ve Karbon Azaltım (EKA) Destek Programı Başvuruları", "https://enerjiverimliligi.enerji.gov.tr/Home/DuyuruDetay?id=1125"));
  assert.deepEqual(enverAnnouncementLinks([{id:1125,duyuruBaslik:"EKA Destek Programı Başvuruları"}, {id:"bad",duyuruBaslik:"Hatalı"}]), [[null,"/Home/DuyuruDetay?id=1125","EKA Destek Programı Başvuruları"]]);
});
test("Eurostars 2027 national rates and stages; ARIS e-signature does not change first deadline", async () => {
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const reviewed = id => ({...calls.find(c => c.id === id), ...reviews[id]});
  const eurostars = reviewed("eurostars-call-12-2027");
  assert.match(eurostars.supportRate, /%75.*%60.*%100/);
  assert.ok(verificationCoverage(eurostars).verifiedCore.includes("supportRate"));
  assert.match(eurostars.fundingAmount,/600.000.*850.000/);
  assert.match(eurostars.followUpStages[1].schedule,/24 Mart 2027/);
  const aris = reviewed("tubitak-aris-2508-2026");
  assert.match(aris.followUpStages[0].schedule, /11\.59 TSİ.*23\.59 TSİ/);
  assert.equal(aris.deadline, "2026-12-21T23:59:00+03:00");
  assert.equal(aris.verificationIssues[0].field, "followUpStages");
});
test("Innowwide is a verified Turkish SME opportunity and closes at 16:00 Turkey time", async () => {
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const id = "eureka-innowwide-5-2026";
  const call = {...calls.find(c => c.id === id), ...reviews[id]};
  assert.equal(verificationCoverage(call).complete, true);
  assert.equal(matchesAudience(call, "Özel sektör"), true);
  assert.deepEqual(call.companyScale, ["KOBİ"]);
  assert.match(call.applicants, /1 Aralık 2024/);
  assert.equal(realStatus(call, Date.parse("2026-12-01T15:59:59+03:00")), "open");
  assert.equal(realStatus(call, Date.parse("2026-12-01T16:00:01+03:00")), "archived");
  assert.ok(call.additionalEvidence.includes("https://www.nif.government.bg/en/news/85"));
  const time = Date.parse("2026-11-06T12:00:00+03:00");
  const portal = {
    identifier:"cascade-44087099-15323", title:"European Partnership on Innovative SMEs/Innowwide CALL 5",
    sourceKind:"cascade", sourceRecordId:"15323",
    url:"https://ec.europa.eu/info/funding-tenders/opportunities/portal/screen/opportunities/competitive-calls-cs/44087099",
    deadline:"2026-12-01T02:00:00.000Z", status:"unknown",
    sourceWarning:"AB verisinde kapanış ve son başvuru alanları farklı.",
  };
  const visible = mergeCalls([call], {calls:[portal, {...portal,identifier:"cascade-44087099-15342",sourceRecordId:"15342",title:"Eurostars Call 12"}]}, time);
  assert.equal(visible.length, 2);
  assert.equal(visible.find(item => item.id === id).deadline, "2026-12-01T16:00:00+03:00");
  assert.equal(visible.filter(item => /innowwide/i.test(item.title)).length, 1);
});
test("Eureka disaster call preserves the international time discrepancy and the separate PRODİS stage", async () => {
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const id = "eureka-disaster-resilience-2026";
  const call = {...calls.find(c => c.id === id), ...reviews[id]};
  assert.deepEqual(verificationCoverage(call).pendingFields, ["deadline"]);
  assert.match(call.verificationIssues[0].message, /17\.00 TSİ.*19\.00 TSİ/);
  assert.match(call.followUpStages[0].schedule, /16 Aralık/);
  assert.equal(realStatus(call, Date.parse("2026-11-06T12:00:00+03:00")), "archived");
});
test("Xecs and SMART classify direct Turkish applicants and preserve invited-only deadlines", async () => {
  const verified = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  for (const [id, closing, followup] of [
    ["eureka-xecs-call-6-2026", "2027-01-21T19:00:00+03:00", "18.00 TSİ"],
    ["eureka-smart-call-10-2026", "2027-01-26T13:00:00+03:00", "12.00 TSİ"],
  ]) {
    const call = {...calls.find(c => c.id === id), ...verified[id]};
    assert.equal(matchesAudience(call,"Özel sektör"),true);
    assert.equal(matchesAudience(call,"Üniversite / Araştırma"),false);
    assert.equal(realStatus(call,Date.parse(closing)),"archived");
    assert.ok(call.followUpStages[0].schedule.includes(followup));
    assert.match(call.followUpStages[0].access,/davet edilen/);
  }
});
test("ENHANCER keeps SME bands distinct and 2508 separates announcement, opening and e-signature", async () => {
  const verified = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const [medium, micro, aris] = ["enhancer-pro-medium-2026", "enhancer-pro-scale-up-2026", "tubitak-aris-2508-2026"]
    .map(id => ({...calls.find(c => c.id === id), ...verified[id]}));
  assert.match(medium.fundingAmount, /70\.000–100\.000/);
  assert.match(micro.fundingAmount, /40\.000–60\.000/);
  assert.ok(!medium.companyScale.includes("Mikro işletme"));
  assert.ok(!micro.companyScale.includes("Orta ölçekli KOBİ"));
  assert.notEqual(micro.applicationLinks[0].url, medium.applicationLinks[0].url);
  for (const call of [medium, micro]) {
    assert.equal(matchesAudience(call, "Özel sektör"), true);
    assert.equal(verificationCoverage(call).complete, true);
    assert.equal(realStatus(call, Date.parse("2026-12-22T19:00:00+03:00")), "archived");
  }
  assert.equal(realStatus(aris, Date.parse("2026-11-08T23:59:59+03:00")), "upcoming");
  assert.equal(realStatus(aris, Date.parse("2026-11-09T00:00:00+03:00")), "open");
  assert.equal(realStatus(aris, Date.parse("2026-12-21T23:59:00+03:00")), "archived");
  assert.match(aris.followUpStages[0].schedule, /28 Aralık/);
  assert.deepEqual(verificationCoverage(aris).pendingFields, ["supportRate"]);
});
test("regional technical support separates application closing from the commitment signature deadline", async () => {
  const verified = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const ids = ["dogaka-yesil-donusum-teknik-2026", "sanayi-yesil-donusum-programi-2026"];
  const [dogaka, ydp] = ids.map(id => ({...calls.find(c => c.id === id), ...verified[id]}));
  assert.match(dogaka.applicants, /Hatay, Kahramanmaraş veya Osmaniye/);
  assert.match(dogaka.fundingAmount, /nakit ödeme yapılmaz/);
  assert.equal(realStatus(dogaka, Date.parse("2026-12-31T23:58:59+03:00")), "open");
  assert.equal(realStatus(dogaka, Date.parse("2026-12-31T23:59:00+03:00")), "archived");
  assert.match(dogaka.followUpStages[0].schedule, /8 Ocak 2027/);
  assert.equal(ydp.deadline, "2026-08-14T23:59:00+03:00");
  assert.equal(realStatus(ydp, Date.parse("2026-11-06T10:00:00+03:00")), "archived");
  assert.ok([dogaka, ydp].every(call => verificationCoverage(call).complete));
  assert.equal(isNationalFundingCandidate(dogaka.title, dogaka.sourceUrl), true);
  assert.equal(isNationalFundingCandidate("Yeşil Dönüşüm Teknik Destek Programı Sonuçları İlan Edildi", "https://www.dogaka.gov.tr/duyuru/sonuclar/847"), false);
  assert.equal(isNationalFundingCandidate("Teknik Destek Programı", "https://www.dogaka.gov.tr/destekler/teknik-destek-programi"), false);
});
test("EIT Urban Mobility remains open for its next submission round after the November cut-off", () => {
  const call = calls.find(c => c.id === "eit-urban-mobility-startups-2026-2028");
  const cutoff = Date.parse("2026-11-16T19:00:00+03:00");
  assert.equal(nextDeadline(call, cutoff - 1), "2026-11-16T19:00:00+03:00");
  assert.equal(nextDeadline(call, cutoff), "2027-01-11T19:00:00+03:00");
  assert.equal(realStatus(call, cutoff), "open");
  assert.equal(realStatus(call, Date.parse("2028-03-13T19:00:00+03:00")), "archived");
});
test("Spark separates unincorporated founders from company applicants and GroundWork preserves a conditional route", async () => {
  const verified = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const [spark, ground] = ["eit-creative-tech-spark-2026", "groundwork-grazing-2026"].map(id => ({...calls.find(c => c.id === id), ...verified[id]}));
  assert.equal(matchesAudience(spark, "Girişimci / Bireysel"), true);
  assert.equal(matchesAudience(spark, "Özel sektör"), false);
  assert.match(spark.applicants, /Tüzel kişiler başvuramaz/);
  assert.match(ground.applicants, /gerekçeli istisna/);
  assert.equal(matchesAudience(ground, "Türkiye’den fonlanamaz"), false);
  for (const [call, deadline] of [[spark, "2026-11-16T19:00:00+03:00"], [ground, "2026-11-19T17:00:00+03:00"]]) {
    assert.equal(verificationCoverage(call).complete, true);
    assert.equal(call.deadline, deadline);
    const portal = {identifier:call.reviewedPortalIdentifier, sourceKind:"cascade", title:call.title, deadline:"2026-11-19T18:00:00Z"};
    assert.equal(mergeCalls([call], {calls:[portal]}, Date.parse(deadline)).length, 1);
    assert.equal(realStatus(call, Date.parse(deadline)), "archived");
  }
});
test("DUT and SBEP keep the organisers' closing times instead of conflicting portal copies", async () => {
  const verified = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const examples = [["dut-2026", "2026-11-17T15:00:00+03:00"], ["sbep-2026", "2026-11-16T17:00:00+03:00"]];
  for (const [id, deadline] of examples) {
    const call = {...calls.find(c => c.id === id), ...verified[id]};
    const portal = {identifier:call.reviewedPortalIdentifier, sourceKind:"cascade", title:call.title, deadline:"2026-11-17T17:00:00Z"};
    const result = mergeCalls([call], {calls:[portal]}, Date.parse(deadline));
    assert.equal(result.length, 1);
    assert.equal(result[0].deadline, deadline);
    assert.equal(result[0].status, "archived");
  }
  assert.deepEqual(verified["dut-2026"].verificationIssues.map(issue => issue.field), ["supportRate"]);
});
test("I3FLOAT retains the verified Turkish cluster route while NACHIP requires EU establishment", async () => {
  const verified = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const reviewed = ["i3float-2026-1", "nachip-2026-2"].map(id => ({...calls.find(c => c.id === id), ...verified[id]}));
  const [wind, hydrogen] = reviewed;
  assert.match(wind.applicants, /Haziran 2026’ya kadar/);
  assert.equal(matchesAudience(wind, "Özel sektör"), true);
  assert.equal(matchesAudience(hydrogen, "Özel sektör"), false);
  assert.equal(matchesAudience(hydrogen, "Türkiye’den fonlanamaz"), true);
  assert.equal(realStatus(wind, Date.parse("2026-11-10T18:59:59+03:00")), "open");
  assert.equal(realStatus(wind, Date.parse("2026-11-10T19:00:00+03:00")), "archived");
  assert.equal(realStatus(hydrogen, Date.parse("2026-11-09T10:00:00+03:00")), "unknown");
  assert.equal(realStatus(hydrogen, Date.parse("2026-11-10T00:00:00+03:00")), "archived");
  assert.ok(reviewed.every(call => verificationCoverage(call).complete));
  const duplicates = reviewed.map(call => ({identifier:call.reviewedPortalIdentifier, sourceKind:"cascade", title:call.title, deadline:"2026-11-10T17:00:00Z"}));
  assert.equal(mergeCalls(reviewed, {calls:duplicates}, Date.parse("2026-11-10T19:00:00+03:00")).length, 2);
});
test("Water4All national steps and invited full proposal do not extend initial application", async () => {
  const verified = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const call = {...calls.find(c => c.id === "water4all-2026"), ...verified["water4all-2026"]};
  assert.equal(realStatus(call, Date.parse("2026-11-10T16:59:59+03:00")), "open");
  assert.equal(realStatus(call, Date.parse("2026-11-10T17:00:00+03:00")), "archived");
  assert.match(call.followUpStages[0].schedule, /16 Kasım.*19 Kasım/);
  assert.match(call.followUpStages[1].schedule, /6 Nisan 2027, 16.00 TSİ/);
  assert.equal(call.applicationLinks[0].url, "https://epss.proposals.ee/water4all/2026");
  assert.equal(verificationCoverage(call).complete, true);
  const duplicate = {identifier: call.reviewedPortalIdentifier, sourceKind: "cascade", title: call.title, deadline: "2026-11-10T15:00:00Z"};
  const results = mergeCalls([call], {calls:[duplicate]}, Date.parse("2026-11-10T17:00:00+03:00"));
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "archived");
});
test("KOSGEB startup programme separates closed development round from continuous establishment support", async () => {
  const verified = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const development = calls.find(c => c.id === "kosgeb-is-gelistirme-2026-3");
  const establishment = calls.find(c => c.id === "kosgeb-is-kurma-surekli");
  const afterTransition = Date.parse("2027-01-01T12:00:00+03:00");
  assert.equal(realStatus(development, afterTransition), "archived");
  assert.equal(realStatus(establishment, afterTransition), "open");
  assert.equal(nextDeadline(establishment, afterTransition), undefined);
  assert.equal(verificationCoverage({...establishment, ...verified[establishment.id]}).complete, true);
  assert.match(development.fundingAmount, /2\.250\.000 TL/);
});
test("national discovery keeps application and extension notices, not result, training or menu pages", () => {
  const url = "https://tubitak.gov.tr/tr/duyuru/ilan";
  assert.equal(isNationalFundingCandidate("TEYDEB 1507 başvuru sonuçları açıklandı", url), false);
  assert.equal(isNationalFundingCandidate("TÜBİTAK BİGG Çağrısı’nın Sonuçları Belli Oldu", url), false);
  assert.equal(isNationalFundingCandidate("Kış Okulu 2026 başvuruları başladı", url), false);
  assert.equal(isNationalFundingCandidate("Sel ve taşkından etkilenen KOBİ’lere faiz/kâr payı desteği", "https://kosgeb.gov.tr/site/tr/genel/detay/9505/destek"), true);
  assert.equal(isNationalFundingCandidate("Kapasite Geliştirme Destek Programı", "https://www.kosgeb.gov.tr/site/tr/genel/destekdetay/9200/program"), false);
  assert.equal(isNationalFundingCandidate("1832 Sanayide Yeşil Dönüşüm Çağrısı Süre Uzatımı", url), true);
  assert.equal(isNationalFundingCandidate("Proje çağrısı", "not a URL"), false);
});
test("TKDK discovery reads the latest IPARD III archive entry and excludes decisions on old applications", () => {
  const origin = "https://www.tkdk.gov.tr";
  const html = `
    <h4>IPARD III 12.Başvuru Çağrı İlanı</h4><a target="_blank" href="/Dokuman/ipard-iii-12-basvuru-cagri-ilani-1612">İndir</a>
    <h4>IPARD III 13. Başvuru Çağrı İlanı</h4><a href="/Dokuman/ipard-iii-13-basvuru-cagri-ilani-1620">İndir</a>
    <h4>IPARD II 15. Başvuru Çağrı İlanı</h4><a href="/Dokuman/ipard-ii-15-basvuru-cagri-ilani-1500">İndir</a>`;
  const links = extractTkdkCallLinks(html);
  assert.equal(links.length, 1);
  assert.match(links[0][2], /III 13/);
  assert.equal(isNationalFundingCandidate(links[0][2], origin + links[0][1]), true);
  assert.equal(isNationalFundingCandidate("IPARD III M7 Çağrı İlanı Tarihinde Değişiklik", origin + "/Duyuru/ipard-iii-m7-cagri-ilani-13179"), true);
  assert.equal(isNationalFundingCandidate("IPARD III 12. Çağrı Dönemi Başvurularının Sıralama Kriteri Puanları Açıklanmıştır", origin + "/Duyuru/ipard-iii-12-cagri-puanlari-13175"), false);
});
test("TKDK M7 has no confirmed application calendar; M1 and M3 close before their document delivery stage", async () => {
  const reviews = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const lookup = id => ({...calls.find(call => call.id === id), ...reviews[id]});
  const pending = lookup("tkdk-ipard-m7-2026");
  assert.equal(realStatus(pending, Date.parse("2026-11-06")), "unknown");
  assert.equal(pending.deadline, undefined);
  for (const [id, cutoff] of [["tkdk-ipard-12-m1-2026", "2026-08-31T18:00:00+03:00"], ["tkdk-ipard-11-m3-2026", "2026-07-13T18:00:00+03:00"]]) {
    const record = lookup(id);
    assert.equal(record.deadline, cutoff);
    assert.equal(realStatus(record, Date.parse(cutoff) + 1), "archived");
    assert.equal(matchesAudience(record, "Özel sektör"), true);
    assert.match(record.followUpStages[0].title, /dosya teslimi/);
    assert.equal(verificationCoverage(record).complete, true);
  }
});
test("an unconfirmed opening does not make a call open or prevent archive after verified closing", async () => {
  const data = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const flood = {...calls.find(c => c.id === "kosgeb-sel-taskin-2026"), ...data["kosgeb-sel-taskin-2026"]};
  assert.equal(realStatus(flood, Date.parse("2026-11-06T12:00:00+03:00")), "unknown");
  assert.equal(realStatus(flood, Date.parse("2026-12-31T18:00:00+03:00")), "unknown");
  assert.equal(realStatus(flood, Date.parse("2027-01-01T00:00:00+03:00")), "archived");
  assert.equal(realStatus({...flood, verificationIssues:[{field:"deadline",message:"Tarih çelişkisi"}]}, Date.parse("2027-01-01T00:00:00+03:00")), "unknown");
});
test("verification coverage separates documented fields, missing values and conflicting sources", async () => {
  const data = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const reviewed = { ...base, ...data[base.id] };
  assert.equal(verificationCoverage(reviewed).complete, true);
  assert.deepEqual(verificationCoverage({ ...reviewed, deadline: "" }).pendingFields, ["deadline"]);
  assert.equal(verificationCoverage({ ...reviewed, evidenceUrl: undefined }).complete, false);
  const phd = calls.find(c => c.id === "tubitak-2244-sanayi-doktora-2026");
  const check = verificationCoverage({ ...phd, ...data[phd.id] });
  assert.deepEqual(check.pendingFields, ["openDate"]);
  assert.equal(phd.applicationLinks[0].url, "https://tybs.tubitak.gov.tr/");
  assert.equal(check.complete, false);
});
test("EIC 2027 publishes the confirmed WIDERA schedule without assigning a contradictory Transition deadline", async () => {
  const data = JSON.parse(await readFile(new URL("../public/verified-conditions.json", import.meta.url), "utf8"));
  const id = "eic-transition-open-2027";
  const transition = {...calls.find(c => c.id === id), ...data[id]};
  const checked = verificationCoverage(transition);
  assert.deepEqual(checked.pendingFields, ["deadline"]);
  assert.equal(transition.openDate,"2027-04-30");
  assert.equal(realStatus(transition,Date.parse("2027-04-30T12:00:00+03:00")),"unknown");
  assert.match(transition.application,/3–5 dakikalık video.*niyet mektubu zorunlu/);
  assert.equal(nextDeadline(transition,now),undefined);
  const step = calls.find(c => c.id === "eic-step-scaleup-2027");
  assert.equal(step.deadlines.length,3);
  assert.match(step.notice,/24 Kasım.*22 Kasım/);
  assert.equal(realStatus({...step,...data[step.id]},Date.parse("2027-09-07")),"unknown");
  const pre = calls.find(c => c.id === "eic-pre-accelerator-2027");
  assert.equal(realStatus(pre,Date.parse("2026-11-05T12:00:00+03:00")),"upcoming");
  assert.equal(realStatus(pre,Date.parse("2027-11-18T19:00:00+03:00")),"archived");
  assert.equal(verificationCoverage({...pre,...data[pre.id]}).complete,true);
});
test("a reviewed national announcement replaces its metadata card without hiding other calls", async () => {
  const feed = JSON.parse(await readFile(new URL("../public/national-calls.json", import.meta.url), "utf8"));
  const reviewed = calls.find(c => c.id === "tubitak-2244-sanayi-doktora-2026");
  const duplicate = { ...reviewed, id: "national-auto-2244", verification: "metadata" };
  const other = { ...duplicate, id: "different-announcement", title: "Farklı TÜBİTAK proje çağrısı açıldı", sourceUrl: "https://tubitak.gov.tr/tr/duyuru/another-announcement" };
  assert.deepEqual(unreviewedAnnouncements([reviewed], [duplicate, other]), [other]);
  assert.ok(unreviewedAnnouncements(calls, feed.calls).every(c => !calls.some(r => r.sourceUrl === c.sourceUrl)));
  assert.equal(realStatus(reviewed, Date.parse("2026-11-05T12:00:00+03:00")), "open");
  assert.equal(realStatus(reviewed, Date.parse("2026-12-22T17:30:00+03:00")), "archived");
});
test("TTO opportunities distinguish open support, closed rounds and service provision", () => {
  const date = Date.parse("2026-09-10T15:00:00Z");
  assert.equal(realStatus(calls.find(c => c.id === "tubitak-1613-ttp"), date), "open");
  assert.equal(realStatus(calls.find(c => c.id === "tubitak-1601-2026-gcip"), date), "archived");
  assert.equal(realStatus(calls.find(c => c.id === "tubitak-1513-tto"), date), "unknown");
  assert.equal(realStatus(calls.find(c => c.id === "msca-staff-exchanges-2027-tto"), date), "unknown");
  assert.equal(calls.find(c => c.id === "tubitak-1831-continuous").ttoRole, "Hizmet sağlayıcı");
  for (const call of calls.filter(c => c.ttoRole)) assert.ok(call.ttoEligibility);
});
const portal = "https://ec.europa.eu/info/funding-tenders/opportunities/portal/screen/opportunities/";
const item = (id, date = "2026-11-04T16:00:00Z") => ({summary:`Topic ${id}`,metadata:{type:["1"],identifier:[id],url:[portal+"topic-details/"+id],deadlineDate:[date],startDate:["2026-01-01T00:00:00Z"],status:["31094502"]}});
test("date-only cut-offs remain uncertain on the local closing day, then advance", () => {
  const call = calls.find(c => c.id === "eit-urban-mobility-startups-2026-2028");
  const dayBefore = Date.parse("2027-04-11T20:59:00Z");
  const closingDay = Date.parse("2027-04-11T21:00:00Z");
  const followingDay = Date.parse("2027-04-12T21:00:00Z");
  assert.equal(nextDeadline(call,dayBefore),"2027-04-12");
  assert.equal(mergeCalls([call],{},dayBefore)[0].calendarDateOnly,true);
  assert.equal(realStatus(call,closingDay),"unknown");
  assert.equal(nextDeadline(call,followingDay),"2027-08-30");
  assert.equal(realStatus(call,followingDay),"open");
  assert.equal(realStatus(call,Date.parse("2028-03-13T19:00:00+03:00")),"archived");
});
test("EIC advances to next deadline instead of archiving entire programme", () => {
  const eic = calls.find(c => c.id === "eic-accelerator-2026");
  assert.equal(nextDeadline(eic,now), "2026-11-04T17:00:00+01:00");
  assert.equal(realStatus(eic,now), "open");
  assert.equal(realStatus(eic,Date.parse("2026-11-04T16:00:00Z")), "archived");
});
test("unknown dates and programme directories are never assumed open", () => {
  assert.equal(realStatus({...base,deadline:undefined}, now), "unknown");
  assert.equal(realStatus({...base,deadline:"bad"}, now), "unknown");
  assert.equal(realStatus({...base,recordType:"program",applicationType:"continuous"}, now), "unknown");
  assert.equal(realStatus({...base,status:"archived",applicationType:"continuous"}, now), "archived");
});
test("sector filter includes general calls only when enabled", () => {
  assert.equal(matchesSector(base,"Otomotiv ve Mobilite"),true);
  assert.equal(matchesSector(base,"Otomotiv ve Mobilite",false),false);
  assert.equal(matchesSector({...base,sectors:undefined},"Otomotiv ve Mobilite"),false);
});
test("search folds Turkish accents and supports multiple words in any order", () => {
  assert.equal(matchesSearch(base,"yesil tubitak"),true);
  assert.equal(matchesSearch(base,"TÜBİTAK yeşil"),true);
  assert.equal(matchesSearch(base,"yesil olmayan-kelime"),false);
});
test("freshness rejects missing, invalid, future and old timestamps", () => {
  for (const date of [undefined,"bad","2030-01-01","2026-07-26"]) assert.equal(stale(date,now),true);
  assert.equal(stale("2026-09-09T10:00:00Z",now),false);
});
test("new API calls actually join displayed collection without duplicate identifiers", () => {
  const record = parseResult(item("HORIZON-TEST"),new Date(now).toISOString());
  const combined = mergeCalls(calls,{checkedAt:new Date(now).toISOString(),calls:[record,record]},now);
  assert.equal(combined.length,calls.length+1);
  const live = combined.find(c=>c.code==="HORIZON-TEST");
  assert.equal(live.verification,"metadata");
  assert.equal(live.verifiedAt,"");
  assert.equal(live.status,"open");
});
test("feed validation rejects unsafe URLs and bad dates", () => {
  const record = parseResult(item("TEST"),new Date(now).toISOString());
  assert.equal(validateFeed({calls:[record]}),true);
  assert.equal(validateFeed({calls:[{...record,url:"javascript:alert(1)"}]}),false);
  assert.equal(validateFeed({calls:[{...record,deadlines:["bad"]}]}),false);
});
test("parser retains all deadlines and normalizes source offsets", () => {
  const sample = item("TEST");
  sample.metadata.deadlineDate = ["bad","2026-09-02T17:00:00.000+0200","2026-11-04T17:00:00.000+0100"];
  const result = parseResult(sample,new Date(now).toISOString());
  assert.equal(result.deadlines.length,2);
  assert.equal(result.deadline,"2026-11-04T16:00:00.000Z");
  assert.equal(parseResult(item("../unsafe"),new Date(now).toISOString()),null);
});
test("cascade and EuropeAid use their own official identities, titles and links", () => {
  const date = new Date(now).toISOString();
  const topic = parseResult(item("PARENT"), date);
  const cascadeInput = {...item("PARENT").metadata,type:["8"],language:["en"],REFERENCE:["12902COMPETITIVE_CALLen"],title:["Parent project"],callTitle:["Separate open call"],url:[portal+"competitive-calls-cs/46813062"],deadlineDate:["2027-02-03T23:59:00Z"],closingDate:["2026-05-19T00:00:00Z"]};
  const cascade = parseResult({metadata:cascadeInput},date);
  assert.equal(cascade.identifier,"cascade-46813062-12902");
  assert.equal(cascade.title,"Separate open call");
  assert.equal(cascade.sourceReference,"PARENT");
  assert.equal(cascade.status,"unknown");
  const otherCascade = parseResult({metadata:{...cascadeInput,REFERENCE:["12903COMPETITIVE_CALLen"],callTitle:["Another competition"]}},date);
  const translated = parseResult({metadata:{...cascadeInput,REFERENCE:["12902COMPETITIVE_CALLfr"],language:["fr"],callTitle:["Autre titre"],deadlineDate:["2027-02-04T23:59:00Z"]}},date);
  const grouped = reconcile([], [cascade,otherCascade,translated],date);
  assert.equal(grouped.length,2);
  assert.equal(grouped[0].title,"Separate open call");
  assert.deepEqual(grouped[0].deadlines,cascade.deadlines);
  const external = parseResult({metadata:{...item("EuropeAid/187670/DD/ACT/Multi").metadata,type:["2"],title:["Cross-border programme"],url:["https://webgate.ec.europa.eu/prospect/external/publishedcalls.htm?callId=187670"]}},date);
  assert.equal(external.identifier,"europeaid-187670");
  assert.equal(validateFeed({calls:[topic,cascade,external]}),true);
  assert.equal(validateFeed({calls:[{...cascade,url:portal+"topic-details/PARENT"}]}),false);
  assert.equal(parseResult({metadata:{...item("PARENT").metadata,type:["8"],callTitle:["Fake"],url:["https://ec.europa.eu.attacker.invalid/competitive-calls-cs/46813062"]}},date),null);
  const migrated = migrateLegacy({calls:[{...topic,sourceKind:undefined},{...topic,identifier:"UNRESOLVED",sourceKind:undefined}]},[topic,cascade,external],[],date);
  assert.equal(migrated.calls.length,3);
  assert.deepEqual(migrated.unresolvedLegacy.map(c=>c.identifier),["UNRESOLVED"]);
  const cards = mergeCalls([],{calls:migrated.calls},now);
  assert.equal(cards.find(c=>c.code===cascade.identifier).status,"unknown");
  assert.equal(cards.find(c=>c.code===topic.identifier).deadline,topic.deadline);
  const reviewed = {...cards.find(c=>c.code===cascade.identifier), id:"reviewed-cascade", code:"Reviewed", reviewedPortalIdentifier:cascade.identifier};
  const withReview = mergeCalls([reviewed],{calls:[cascade,otherCascade]},now);
  assert.equal(withReview.length,2);
  assert.equal(withReview.some(c=>c.id==="reviewed-cascade"),true);
  assert.equal(withReview.some(c=>c.code===otherCascade.identifier),true);
});
test("legacy entries are preserved for audit but never shown with a guessed topic URL", () => {
  const date = new Date(now).toISOString();
  const archived = parseResult(item("OLD","2026-08-01T00:00:00Z"),date);
  const legacy = {...archived,sourceKind:undefined};
  assert.deepEqual(mergeCalls([],{calls:[legacy]},now),[]);
  const migrated = migrateLegacy({calls:[legacy]},[],[archived],date);
  assert.equal(migrated.unresolvedLegacy.length,0);
  assert.equal(mergeCalls([],{calls:migrated.calls},now)[0].status,"archived");
});
test("archive retained; missing future record marked unknown; obsolete deadline replaced", () => {
  const date = new Date(now).toISOString();
  const old = parseResult(item("OLD","2026-07-01T00:00:00Z"),date);
  const missing = parseResult(item("MISSING"),date);
  const changed = parseResult(item("CHANGED","2026-12-01T00:00:00Z"),date);
  const current = parseResult(item("CHANGED"),date);
  const result = reconcile([old,missing,changed],[current],date);
  assert.equal(result.length,3);
  assert.equal(result.find(c=>c.identifier==="MISSING").status,"unknown");
  assert.equal(result.find(c=>c.identifier==="CHANGED").deadlines.length,1);
  assert.equal(result.find(c=>c.identifier==="CHANGED").deadline,current.deadline);
});
test("pagination fetches all pages, not first twelve records", async () => {
  const visited=[];
  const fake = async url => {
    const p=Number(url.searchParams.get("pageNumber")); visited.push(p);
    return {ok:true,json:async()=>({totalResults:205,results:Array.from({length:p===3?5:100},(_,i)=>item(`TEST-${p}-${i}`))})};
  };
  const result=await collect(fake,new Date(now).toISOString());
  assert.equal(result.calls.length,205);
  assert.deepEqual(visited.sort(),[1,2,3]);
});
test("partial pagination is rejected rather than publishing a success timestamp", async () => {
  const fake=async url=>({ok:true,json:async()=>({totalResults:101,results:url.searchParams.get("pageNumber")==="1"?Array.from({length:100},(_,i)=>item(`TEST-${i}`)):[]})});
  await assert.rejects(()=>collect(fake,new Date(now).toISOString()),/Incomplete/);
});
test("old archive rows are recovered only by an exact official identifier", async () => {
  const fake = async (_url, { body }) => {
    const q = JSON.parse(await body.get("query").text());
    const lookup = q.bool.must.find(x => x.terms?.identifier);
    const results = lookup ? [item("ARCHIVE","2026-02-01T00:00:00Z"), item("UNRELATED","2026-02-01T00:00:00Z")] : [item("CURRENT")];
    return {ok:true,json:async()=>({totalResults:results.length,results})};
  };
  const result=await collect(fake,new Date(now).toISOString(),{legacyIdentifiers:["ARCHIVE"]});
  assert.deepEqual(result.calls.map(c=>c.identifier),["CURRENT"]);
  assert.deepEqual(result.historical.map(c=>c.identifier),["ARCHIVE"]);
});
test("Horizon budget uses exact topic and separates annual amount from expected contribution", () => {
  const sample = item("HORIZON-TEST");
  const row = {action:"HORIZON-TEST - HORIZON-IA",budgetYearMap:{"2027":"30000000"},minContribution:10000000,maxContribution:10000000,expectedGrants:3};
  const source = "https://ec.europa.eu/info/funding-tenders/opportunities/docs/2021-2027/horizon/example.pdf";
  Object.assign(sample.metadata, {
    frameworkProgramme:["43108390"],
    topicConditions:[`<a href="${source}">Work programme</a><a href="https://example.com/file.pdf">Other</a>`],
    budgetOverview:[JSON.stringify({budgetTopicActionMap:{a:[row],b:[{...row,action:"HORIZON-TEST-OTHER - HORIZON-IA",budgetYearMap:{"2027":"999"}}]}})]
  });
  const stamp = new Date(now).toISOString();
  const record = parseResult(sample,stamp);
  assert.deepEqual(record.sourceBudget,[{action:"HORIZON-IA",yearly:{"2027":30000000},min:10000000,max:10000000,grants:3}]);
  assert.deepEqual(record.conditionDocuments,[source]);
  assert.equal(validateFeed({calls:[record]}),true);
  assert.equal(validateFeed({calls:[{...record,conditionDocuments:[null]}]}),false);
  const [card] = mergeCalls([],{calls:[record]},now);
  assert.match(card.fundingAmount,/30\.000\.000/);
  assert.match(card.fundingAmount,/Proje başına beklenen AB katkısı: .*10\.000\.000/);
  assert.equal(card.verification,"metadata");
  assert.equal(card.applicantGroups,undefined);
  const different = {...record,sourceBudget:[{...record.sourceBudget[0],yearly:{"2027":20000000}}]};
  const [conflict] = reconcile([], [record,different,record],stamp);
  assert.equal(conflict.sourceBudgetConflict,true);
  assert.equal(conflict.sourceBudget,undefined);
  sample.metadata.budgetOverview=[JSON.stringify({budgetTopicActionMap:{shared:[row,{...row,action:"HORIZON-TEST-OTHER - HORIZON-IA"}]}})];
  assert.deepEqual(parseResult(sample,stamp).sourceBudget[0].yearly,{});
});
test("midnight placeholder dates do not assert an exact closing hour or same-day archive", () => {
  const record = parseResult(item("TEST","2026-11-04T00:00:00Z"),new Date(now).toISOString());
  const onDay = mergeCalls([],{calls:[record]},Date.parse("2026-11-04T12:00:00+03:00"))[0];
  assert.equal(onDay.status,"unknown");
  assert.equal(onDay.calendarDateOnly,true);
  assert.equal(mergeCalls([],{calls:[record]},Date.parse("2026-11-05T00:00:00+03:00"))[0].status,"archived");
});
test("curated identifiers unique and official links use HTTPS", () => {
  assert.equal(new Set(calls.map(c=>c.id)).size,calls.length);
  for(const call of calls) {
    assert.ok(call.sourceUrl.startsWith("https://"));
    if(call.deadline) assert.ok(Number.isFinite(Date.parse(call.deadline)),call.id);
    assert.ok(call.sectors?.length,call.id);
  }
});
test("scheduled update and deployment are in the same workflow", async () => {
  const workflow=await readFile(new URL("../.github/workflows/pages.yml",import.meta.url),"utf8");
  assert.match(workflow,/schedule:/); assert.match(workflow,/npm run update:calls/); assert.match(workflow,/actions\/deploy-pages/);
  const old=await readFile(new URL("../.github/workflows/update-calls.yml",import.meta.url),"utf8");
  assert.doesNotMatch(old,/schedule:/);
});
