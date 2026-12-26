       IDENTIFICATION DIVISION.
       PROGRAM-ID. GENLOAD.
      * Makes up a load of cars: as many as the PARM says. PARM=1000
      * is more than one track holds. PARM=FOREVER never stops, so
      * the system stops it (S322) when its TIME runs out.
       ENVIRONMENT DIVISION.
       INPUT-OUTPUT SECTION.
       FILE-CONTROL.
           SELECT LOAD-FILE ASSIGN TO LOADOUT.
       DATA DIVISION.
       FILE SECTION.
       FD  LOAD-FILE.
       01  LOAD-REC.
           05 LD-NO              PIC X(8).
           05 FILLER             PIC X.
           05 LD-GOODS           PIC X(12).
           05 FILLER             PIC X.
           05 LD-TONS            PIC 9(3)V9.
           05 FILLER             PIC X(54).
       WORKING-STORAGE SECTION.
       01  WS-NUM.
           05 WS-N               PIC 9(6) VALUE 0.
           05 FILLER             PIC X VALUE SPACE.
       01  WS-CAR.
           05 FILLER             PIC XX VALUE "GL".
           05 WS-CAR-NO          PIC 9(6) VALUE 0.
       01  WS-I                  PIC 9(6) VALUE 0.
       01  WS-K                  PIC S9(4) COMP-5 VALUE 0.
       01  WS-FOREVER            PIC X VALUE "N".
       LINKAGE SECTION.
       01  PARM-AREA.
           05 PARM-LEN           PIC S9(4) COMP.
           05 PARM-TEXT          PIC X(100).
       PROCEDURE DIVISION USING PARM-AREA.
       MAIN-LINE.
           IF PARM-LEN > 6 AND PARM-TEXT(1:7) = "FOREVER"
               MOVE "Y" TO WS-FOREVER
           END-IF
           PERFORM VARYING WS-K FROM 1 BY 1 UNTIL WS-K > PARM-LEN
               IF PARM-TEXT(WS-K:1) >= "0" AND PARM-TEXT(WS-K:1) <= "9"
                   MOVE WS-NUM(2:5) TO WS-NUM(1:5)
                   MOVE PARM-TEXT(WS-K:1) TO WS-NUM(6:1)
               END-IF
           END-PERFORM
           OPEN OUTPUT LOAD-FILE
           PERFORM VARYING WS-I FROM 1 BY 1
                   UNTIL WS-I > WS-N AND WS-FOREVER = "N"
               MOVE SPACES TO LOAD-REC
               MOVE WS-I TO WS-CAR-NO
               MOVE WS-CAR TO LD-NO
               MOVE "GRAVEL" TO LD-GOODS
               MOVE 61.5 TO LD-TONS
               IF WS-FOREVER = "N"
                   WRITE LOAD-REC
               END-IF
           END-PERFORM
           CLOSE LOAD-FILE
           DISPLAY "GENLOAD: " WS-N " CARS"
           GOBACK.
