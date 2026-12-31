import test from 'node:test';
import assert from 'node:assert/strict';
import {nationalAnnouncementKey} from '../app/national-announcements.mjs';
test('SSB original notice and deadline extension keep separate identities',()=>{
  const old='https://arge.ssb.gov.tr/HaberDuyuru?q=';
  for(const [id,suffix] of [['6402','Zp2zmo'],['6215','aKOByq'],['5637','C5o8ln']]){
    const target=nationalAnnouncementKey(old+id);
    assert.ok(target.startsWith('https://www.ssb.gov.tr/duyuru/') && target.endsWith(suffix));
    assert.equal(nationalAnnouncementKey(target),target);
  }
  assert.equal(nationalAnnouncementKey(old+'4951'),old+'4951');
});
