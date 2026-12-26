import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runJob } from '../src/jcl/run.js';
import { System, makeDataset } from '../src/jcl/system.js';
import { loadYard, readJob } from '../samples/index.js';

const read = p => readFile(new URL(`../samples/${p}`, import.meta.url), 'utf8');
const yard = async () => new System((await loadYard(read)).map(makeDataset));
const NOW = new Date(2026, 11, 26, 18, 43, 12);
const run = async (jcl, sys) => runJob(jcl, sys ?? await yard(), { now: NOW, jobNumber: 1234 });
const step = (r, n) => r.steps.find(s => s.name === n);
const spool = (r, dd, st) => r.spool.find(s => s.dd === dd && (!st || s.step === st))?.lines ?? [];

test('the night freight', async () => {
  const sys = await yard();
  const r = await run(await readJob(read, 'FREIGHT'), sys);
  assert.equal(r.result, 'RC=0004');
  assert.deepEqual(r.steps.map(s => [s.name, s.status, s.rc]), [
    ['SWEEP', 'ran', 0], ['WEIGH.SCALE', 'ran', 4], ['MARSHAL', 'ran', 0], ['BILL', 'ran', 0], ['HEAVY', 'ran', 0], ['PRINT', 'ran', 0]]);
  const bills = sys.lookup('RAIL.FREIGHT.BILLS');
  assert.ok(bills, 'the bills are cataloged');
  assert.equal(bills.records.length, 13);
  assert.match(bills.records[0], /^CN771500  AUTOMOBILES    41\.2   18\.75     \$772\.50/);
  assert.match(bills.records.at(-1), /^TOTAL .* \$\d{2},\d{3}\.\d\d/);
  assert.deepEqual(spool(r, 'SORTOUT', 'HEAVY').map(l => l.trim()), ['CSX10078  STEEL         TONS 104.8  OVER THE AXLE LIMIT']);
  assert.ok(![...sys.sets.keys()].some(k => k.startsWith('SYS')), 'temporary data sets are gone at the end');
  // Run it again: SWEEP deletes last night's bills first, so it works twice.
  const again = await run(await readJob(read, 'FREIGHT'), sys);
  assert.equal(again.result, 'RC=0004');
  assert.ok(spool(again, 'SYSPRINT', 'SWEEP').some(l => l.includes('IDC0550I ENTRY (A) RAIL.FREIGHT.BILLS DELETED')));
});

test('a data exception flushes the steps after it, but not IF ABEND or COND=EVEN', async () => {
  const r = await run(await readJob(read, 'SMUDGE'));
  assert.equal(r.result, 'ABEND=S0C7');
  assert.deepEqual(r.steps.map(s => [s.name, s.status, s.abend]), [
    ['WEIGH.SCALE', 'ran', 'S0C7'], ['MARSHAL', 'flush', null], ['TELL', 'ran', null], ['CHECK', 'ran', null], ['SWEEP', 'ran', null]]);
  assert.ok(spool(r, 'JESYSMSG').some(l => l.startsWith('IEF450I SMUDGE WEIGH    SCALE - ABEND=S0C7')));
});

test('compile, link and go, then COND and IF', async () => {
  const r = await run(await readJob(read, 'BUILD'));
  assert.deepEqual(r.steps.map(s => [s.name, s.status, s.rc]), [
    ['CLG.COB', 'ran', 0], ['CLG.LKED', 'ran', 0], ['CLG.GO', 'ran', 4], ['GREEN', 'ran', 0], ['RED', 'cond', null], ['AMBER', 'ran', 8], ['NEVER', 'if', null], ['AFTERRED', 'if', null]]);
  assert.equal(r.result, 'RC=0008');
  assert.ok(spool(r, 'SYSOUT', 'CLG.GO').includes('RCSET: ENDING WITH RETURN CODE 0004'));
});

test('out of space, COND=ONLY, and a runaway stopped by TIME', async () => {
  const sys = await yard();
  const r = await run(await readJob(read, 'OUTOFSPC'), sys);
  assert.deepEqual(r.steps.map(s => [s.name, s.status, s.abend]), [['LOAD', 'ran', 'SD37'], ['CLEANUP', 'ran', null], ['RUNAWAY', 'ran', 'S322']]);
  assert.equal(sys.lookup('RAIL.GRAVEL.LOAD'), null, 'the abnormal DISP deleted it');
});

test('a data set that is not there is a JCL error', async () => {
  const r = await run(await readJob(read, 'LOSTCAR'));
  assert.equal(r.result, 'JCL ERROR');
  assert.deepEqual(r.steps.map(s => [s.name, s.status]), [['LIST', 'ran'], ['COUPLE', 'jcl'], ['NEXT', 'notrun']]);
  assert.ok(spool(r, 'JESYSMSG').includes('IEF212I LOSTCAR COUPLE SYSUT1 - DATA SET NOT FOUND'));
  assert.ok(spool(r, 'SYSPRINT', 'LIST').some(l => l.includes('NONVSAM ------- RAIL.FREIGHT.MANIFEST')));
});

test('JCL that does not convert never runs', async () => {
  const r = await run(`//BAD JOB\n//S1 EXEC PGM=IEFBR14,COND=(4,XX)\n`);
  assert.equal(r.result, 'JCL ERROR');
  assert.equal(r.steps.length, 0);
  const r2 = await run(`//BAD JOB\n//S1 EXEC PGM=IEFBR14\n//DD1 DD DSN=A.B,DISP=(NEW,CATLG),\n//  SPACE=(TRK,1\n`);
  assert.equal(r2.result, 'JCL ERROR');
});

test('a new data set with a name already in the catalog fails allocation', async () => {
  const r = await run(`//DUP JOB\n//S1 EXEC PGM=IEFBR14\n//DD1 DD DSN=RAIL.TARIFF,DISP=(NEW,CATLG),SPACE=(TRK,1)\n`);
  assert.equal(r.result, 'JCL ERROR');
  assert.ok(spool(r, 'JESYSMSG').some(l => l.startsWith('IGD17101I DATA SET RAIL.TARIFF NOT DEFINED')));
});

test('a program nobody has is S806', async () => {
  const r = await run(`//NOPE JOB\n//S1 EXEC PGM=CABOOSE\n`);
  assert.equal(r.result, 'ABEND=S806');
});

test('a missing DD with no FILE STATUS is U4038', async () => {
  const r = await run(`//MISS JOB\n//S1 EXEC PGM=WEIGHIN\n//STEPLIB DD DSN=RAIL.LOADLIB,DISP=SHR\n//WEIGHED DD DUMMY\n`);
  assert.equal(r.result, 'ABEND=U4038');
});

test('JOB COND stops the job, TYPRUN=SCAN runs nothing', async () => {
  const jcl = `//JC JOB COND=(4,LE)\n//S1 EXEC PGM=RCSET,PARM='4'\n//STEPLIB DD DSN=RAIL.LOADLIB,DISP=SHR\n//S2 EXEC PGM=IEFBR14\n`;
  const r = await run(jcl);
  assert.deepEqual(r.steps.map(s => s.status), ['ran', 'jobcond']);
  const s = await run(`//SC JOB TYPRUN=SCAN\n//S1 EXEC PGM=IEFBR14\n`);
  assert.equal(s.result, 'SCANNED');
});

test('in-stream procedure, overrides and symbols', async () => {
  const jcl = `//PROCS JOB
//COPY  PROC IN=,OUT=SYSOUT
//GEN   EXEC PGM=IEBGENER
//SYSPRINT DD DUMMY
//SYSIN DD DUMMY
//SYSUT1 DD DSN=&IN,DISP=SHR
//SYSUT2 DD SYSOUT=*
//      PEND
//         SET WHAT=TARIFF
//C1   EXEC COPY,IN=RAIL.&WHAT
//GEN.SYSUT2 DD DSN=&&COPY,DISP=(NEW,PASS),SPACE=(TRK,1)
//C2   EXEC PGM=IEBGENER
//SYSPRINT DD DUMMY
//SYSIN DD DUMMY
//SYSUT1 DD DSN=*.C1.GEN.SYSUT2,DISP=(OLD,DELETE)
//       DD *
EXTRA CARD
/*
//SYSUT2 DD SYSOUT=*
`;
  const r = await run(jcl);
  assert.equal(r.result, 'RC=0000');
  const out = spool(r, 'SYSUT2', 'C2');
  assert.equal(out.length, 6);
  assert.equal(out.at(-1), 'EXTRA CARD');
  assert.ok(r.spool.find(s => s.dd === 'JESJCL').lines.some(l => l.includes('IEFC653I SUBSTITUTION JCL - DSN=RAIL.TARIFF,DISP=SHR')));
});
