// The rail yard: every data set on the system, and the catalog that says where
// each one is. A data set kept but not cataloged is still on its volume, on a
// siding with no sign: a job can only find it again with VOL=SER.

let volumes = 0;

export function makeDataset({ dsn, records = [], lrecl = 80, recfm = 'FB', dsorg = 'PS', members = null, volser = null, cataloged = true, space = null, temp = false, origin = 'yard' }) {
  const fixed = recfm.startsWith('F') && lrecl ? records.map(r => r.padEnd(lrecl).slice(0, lrecl)) : [...records];
  return { dsn, records: fixed, lrecl, recfm, dsorg, members: dsorg === 'PO' ? Object.fromEntries(Object.entries(members ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v.split('\n') : [...v]])) : null, volser: volser ?? `RAIL0${(volumes++ % 9) + 1}`, cataloged, space, temp, origin };
}

export class System {
  constructor(datasets = []) {
    this.sets = new Map();          // dsn -> data set, cataloged or not
    this.log = [];                  // what changed, for the picture
    for (const d of datasets) this.sets.set(d.dsn, d);
  }
  clone() {
    const s = new System();
    for (const [k, d] of this.sets) s.sets.set(k, { ...d, records: [...d.records], members: d.members ? Object.fromEntries(Object.entries(d.members).map(([m, r]) => [m, [...r]])) : null });
    return s;
  }
  lookup(dsn) { const d = this.sets.get(dsn); return d && d.cataloged ? d : null; }
  onVolume(dsn, volser) { const d = this.sets.get(dsn); return d && (!volser || d.volser === volser) ? d : null; }
  /** RAIL.PAY.* is one qualifier, RAIL.** is any number. */
  matching(pattern) {
    const re = new RegExp('^' + pattern.split('.').map(q => q === '**' ? '.*' : q.replace(/\*/g, '[^.]*').replace(/%/g, '[^.]')).join('\\.').replace(/\\\.\.\*$/, '(\\..*)?') + '$');
    return [...this.sets.values()].filter(d => d.cataloged && re.test(d.dsn)).map(d => d.dsn).sort();
  }
  add(d, step) { this.sets.set(d.dsn, d); this.log.push({ k: 'add', dsn: d.dsn, step, cataloged: d.cataloged }); }
  scratch(dsn, step) { if (this.sets.delete(dsn)) this.log.push({ k: 'delete', dsn, step }); }
  uncatalog(dsn, step) { const d = this.sets.get(dsn); if (d) { d.cataloged = false; this.log.push({ k: 'uncatalog', dsn, step }); } }
  touch(dsn, step) { this.log.push({ k: 'write', dsn, step }); }
  list() { return [...this.sets.values()].sort((a, b) => a.dsn.localeCompare(b.dsn)); }
  toJSON() { return this.list(); }
  static from(list) { return new System(list.map(d => makeDataset(d))); }
}
