# JCL Railway

**A JCL emulator where each job step is a train station and each data set is freight.**
Submit a z/OS job and watch it run: the train stops at each step's station, data sets ride in
as cars from the yard, a step's condition code turns its signal green or red, and each DISP
says where each car goes next. The picture is drawn by a COBOL program on your GPU, with
[cobgl](https://github.com/cobolverse/cobgl).

**Try it: [cobolverse.github.io/jcl-railway](https://cobolverse.github.io/jcl-railway/)**

It runs in the browser with no build step. To run it yourself, serve this directory and open it:

```sh
python3 -m http.server 8000      # then http://localhost:8000/
```

## What is real

The JCL: the converter's and the initiator's rules, as far as they go here.

| | |
|---|---|
| Statements | `JOB`, `EXEC`, `DD`, `PROC`/`PEND`, `SET`, `JCLLIB`, `INCLUDE`, `IF`/`THEN`/`ELSE`/`ENDIF`, `//*` comments, `/*`, the null statement |
| Cards | the name in column 3, operands to the first blank, continuation after a comma (columns 4-16), continued apostrophes, columns 72-80 ignored, data with no DD in front getting a generated `//SYSIN DD *` |
| Symbols | `&NAME` and `&NAME.` from `SET`, `PROC` defaults and `EXEC` overrides, `&SYSUID`, and `IEFC653I SUBSTITUTION JCL` in the listing |
| Procedures | in-stream, and from `RAIL.PROCLIB` through `JCLLIB ORDER=`, nested; `PARM.PROCSTEP=`, `COND.PROCSTEP=`, and `//PROCSTEP.DDNAME` overrides and additions |
| DD | `DSN=` with members, `&&` temporary data sets, `DSN=*.STEP.PROCSTEP.DD` backward references, `DISP=(status,normal,abnormal)` with every status and disposition, `DD *`, `DD DATA,DLM=`, `DUMMY`, `NULLFILE`, `SYSOUT=`, concatenations, `SPACE=` (TRK, CYL, blocks, directory blocks), `DCB=` and `LRECL=`, `VOL=SER=` for an uncataloged data set, `STEPLIB`, `JOBLIB` |
| Running | `COND=` on EXEC, with up to eight tests, step names and `EVEN`/`ONLY`; `COND=` on JOB; `IF` with `RC`, `step.RC`, `ABEND`, `ABENDCC=` and `step.RUN`; flushing after an abend; `TIME=`; `TYPRUN=SCAN` |
| Failing | IEF212I DATA SET NOT FOUND and IGD17101I duplicate names (JCL errors), S806 (no such program), S013 (an LRECL that doesn't match, a member that isn't there), SB37 and SD37 (out of space), S0C7 (a blank or a letter in a number), S322 (out of time), U4038 (a missing DD with no FILE STATUS), and a user abend from `CALL "CEE3ABD"` |

The output is a JES2 job log: JESMSGLG with the step summary, JESJCL with the statement numbers,
JESYSMSG with IEF236I, IEF142I, IEF285I and the rest, and a spool file for each SYSOUT DD.

## The programs

| Program | |
|---|---|
| `IEFBR14` | does nothing, so the DD statements do the work |
| `IEBGENER` | SYSUT1 to SYSUT2 |
| `SORT`, `ICEMAN` | `SORT FIELDS=` (CH and ZD), `OPTION COPY`, `INCLUDE`/`OMIT COND=`, `SUM FIELDS=`, `INREC`/`OUTREC FIELDS=` or `BUILD=` |
| `IDCAMS` | `DELETE` (with `*`), `LISTCAT`, `REPRO`, `PRINT`, `SET MAXCC`, `IF LASTCC` |
| `IGYCRCTL` | compiles COBOL from SYSIN with cobgl, the object deck to SYSLIN |
| `IEWL` | binds SYSLIN into a load module in the SYSLMOD library |

A user program is a load module in a library, found through STEPLIB or JOBLIB: COBOL source that
cobgl compiles when the step starts. `samples/programs` has four: WEIGHIN (the weigh station),
BILLING, RCSET (ends with the code in its PARM) and GENLOAD. Their source is also in RAIL.COBOL,
which the page lets you edit and compile with the "Compile, link and go" job.

## COBOL with files, on cobgl

cobgl compiles COBOL to a shader, or to JavaScript, and its programs have no files: a program is
called, works on its LINKAGE SECTION, and returns. `src/cobol/bridge.js` rewrites a batch program
into that shape, the way an access method would work on a railway. Before the program is called,
each input data set's records are loaded into a table in its LINKAGE SECTION: the freight goes on
the train. `READ` takes the next record, `AT END` and `NOT AT END` become `IF` and `ELSE`, `WRITE`
puts a record in an output table, and the system unloads the tables when the program returns,
checking LRECL and SPACE as it goes. It also rewrites `DISPLAY` (to SYSOUT, or to the job log with
`UPON CONSOLE`), `ACCEPT` (from SYSIN, or the date and time), `RETURN-CODE`, `STOP RUN`,
`CALL "CEE3ABD"`, the PARM (a halfword length and the text, as the system passes it), and numeric
editing such as `ZZ,ZZ9.99-` and `$$$,$$9.99`, which cobgl doesn't have. The rest of the program is
compiled as it was written.

On top of cobgl's JavaScript, `src/cobol/run.js` adds two checks a mainframe makes in hardware:
every byte of a zoned decimal number must be a digit (S0C7), and a loop that never ends is
cancelled when its TIME is up (S322).

What cobgl's subset doesn't have isn't here either: `GO TO`, `INSPECT`, `STRING`, more than nine
digits in a number, and a group of only numbers used as text (put a `PIC X` in it). VSAM, GDGs and
a `SORT` inside a program are later stops on the line.

## The picture

`src/railway/RAILWAY.cob` is called once for every pixel, every frame, by cobgl's stage. Its
LINKAGE SECTION holds tables of track segments, stations and cars, which the page fills from
`src/railway/scene.js`: the timetable of the job that has already run, worked out from its
steps, their allocations and their dispositions. Without WebGL 2 there is a plain canvas fallback.

cobgl is in `vendor/cobgl`, copied unchanged from its main branch (see `vendor/cobgl/VERSION`).

## Tests

```sh
npm test                       # the JCL, the bridge and every sample job, in Node
node test/browser.mjs shots    # every sample in Chromium, with pictures (wants playwright)
```
