// The samples: the jobs, and the rail yard they start from. `read(path)` reads a
// file from this folder: fetch in the browser, fs in Node.

export const JOBS = [
  { id: 'FREIGHT', title: 'The night freight', blurb: 'Weigh, sort, bill. A procedure with symbols, temporary data sets passed between steps, COND= and IF/THEN.' },
  { id: 'SMUDGE', title: 'The smudged waybill', blurb: 'A blank where a digit should be: S0C7. The steps after it are flushed, unless they say IF ABEND or COND=EVEN.' },
  { id: 'BUILD', title: 'Compile, link and go', blurb: 'COBOL from RAIL.COBOL compiled with cobgl, bound into a load library and run. Then COND= tests and RUN.' },
  { id: 'OUTOFSPC', title: 'Too many cars', blurb: 'A thousand records into one track: SD37. COND=ONLY, and a runaway program stopped by TIME=: S322.' },
  { id: 'LOSTCAR', title: 'The lost car', blurb: 'A typo in a DSN: IEF212I DATA SET NOT FOUND, and the job ends with a JCL error.' },
];
export const PROGRAMS = ['WEIGHIN', 'BILLING', 'RCSET', 'GENLOAD'];
const PROCS = ['WEIGH', 'COBCLG'];

const lines = t => t.replace(/\r/g, '').replace(/\n$/, '').split('\n');

export async function loadYard(read) {
  const src = {}, procs = {};
  for (const p of PROGRAMS) src[p] = lines(await read(`programs/${p}.cbl`));
  for (const p of PROCS) procs[p] = lines(await read(`procs/${p}.jcl`));
  const data = async n => lines(await read(`data/${n}.txt`));
  return [
    { dsn: 'RAIL.FREIGHT.MANIFEST', records: await data('MANIFEST'), lrecl: 80 },
    { dsn: 'RAIL.FREIGHT.SMUDGED', records: await data('SMUDGED'), lrecl: 80 },
    { dsn: 'RAIL.TARIFF', records: await data('TARIFF'), lrecl: 80 },
    { dsn: 'RAIL.CNTL', dsorg: 'PO', lrecl: 80, members: { BYGOODS: await data('BYGOODS') } },
    { dsn: 'RAIL.COBOL', dsorg: 'PO', lrecl: 80, members: src },
    { dsn: 'RAIL.LOADLIB', dsorg: 'PO', lrecl: 80, members: Object.fromEntries(PROGRAMS.map(p => [p, [`*COBGL MODULE NAME=${p}`, ...src[p]]])) },
    { dsn: 'RAIL.PROCLIB', dsorg: 'PO', lrecl: 80, members: procs },
  ];
}
export const readJob = (read, id) => read(`jobs/${id}.jcl`);
