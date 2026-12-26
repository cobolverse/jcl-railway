       IDENTIFICATION DIVISION.
       PROGRAM-ID. RCSET.
      * Ends with the return code its PARM asks for: PARM='8' ends
      * with 8. For trying COND= and IF/THEN/ELSE.
       DATA DIVISION.
       WORKING-STORAGE SECTION.
       01  WS-RC-TEXT.
           05 WS-RC              PIC 9(4) VALUE 0.
           05 FILLER             PIC X VALUE SPACE.
       01  WS-K                  PIC S9(4) COMP-5 VALUE 0.
       LINKAGE SECTION.
       01  PARM-AREA.
           05 PARM-LEN           PIC S9(4) COMP.
           05 PARM-TEXT          PIC X(100).
       PROCEDURE DIVISION USING PARM-AREA.
       MAIN-LINE.
           MOVE 0 TO WS-RC
           PERFORM VARYING WS-K FROM 1 BY 1 UNTIL WS-K > PARM-LEN
               IF PARM-TEXT(WS-K:1) >= "0" AND PARM-TEXT(WS-K:1) <= "9"
                   MOVE WS-RC-TEXT(2:3) TO WS-RC-TEXT(1:3)
                   MOVE PARM-TEXT(WS-K:1) TO WS-RC-TEXT(4:1)
               END-IF
           END-PERFORM
           DISPLAY "RCSET: ENDING WITH RETURN CODE " WS-RC
           MOVE WS-RC TO RETURN-CODE
           GOBACK.
