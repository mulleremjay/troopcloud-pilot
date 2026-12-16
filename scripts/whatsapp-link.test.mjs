import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('../troopcloud-contacts.js',import.meta.url),'utf8');
const whatsappLink = runInNewContext(source+'\nwhatsappLink');
const message = 'Hi Thandi, about Box Office & Crew #42: ';
const expected = 'https://wa.me/27821234567?text=Hi%20Thandi%2C%20about%20Box%20Office%20%26%20Crew%20%2342%3A%20';

test('WhatsApp links normalise a local South African number and encode the message',()=>{
  assert.equal(whatsappLink('082 123-4567',message),expected);
});

test('WhatsApp links accept both forms of the South African international prefix',()=>{
  assert.equal(whatsappLink('+27 82-123-4567',message),expected);
  assert.equal(whatsappLink('27821234567',message),expected);
});

test('WhatsApp links are omitted for invalid numbers',()=>{
  for(const invalid of ['082123','08212345678','+270821234567','0000000000','082 CALL ME','+27 82 123 4567 ext 2']){
    assert.equal(whatsappLink(invalid,message),'');
  }
});

test('WhatsApp links are omitted for missing or blank numbers',()=>{
  for(const empty of [undefined,null,'','   ']) assert.equal(whatsappLink(empty,message),'');
});
