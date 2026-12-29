import assert from 'node:assert/strict';
import {atPost,hasRole} from '../unread.ts';
const role={name:'広報',timeline:[['a',11,'部員'],['a',24,'連絡係'],['b',1,'他'],['a',25,'広報']]};
for(const [seq,name] of [[1,''],[10,''],[11,'部員'],[23,'部員'],[24,'連絡係'],[25,'広報'],[99,'広報']])
 assert.equal(atPost(role,'a',seq),name);
assert.equal(atPost(role,'b',4),'他');
assert.equal(atPost(role,'new',1),'広報');
assert.equal(hasRole('@広報部 お知らせ','広報'),false);
assert.equal(hasRole('連絡 @広報、お知らせ','広報'),true);
assert.equal(hasRole('me@example.com','example'),false);
for(const word of ['𠮷','か\u3099','𐐀']){
 assert.equal(hasRole(word+'@広報','広報'),false);
 assert.equal(hasRole('@広報'+word,'広報'),false);
}
assert.equal(hasRole('🎉@広報🎉','広報'),true);
assert.equal(hasRole('連絡 @a.b+','a.b+'),true);
assert.equal(hasRole('連絡 @aXb','a.b'),false);
console.log('role name boundaries, channel scope and punctuation OK');
