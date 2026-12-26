       IDENTIFICATION DIVISION.
       PROGRAM-ID. WEIGHIN.
      * The weigh station. Every car on the manifest goes over the
      * scale: its weight is checked, and it leaves with a mark.
      * A car over the axle limit gets an X, and the step ends
      * with return code 4, which the JCL can test.
       ENVIRONMENT DIVISION.
       INPUT-OUTPUT SECTION.
       FILE-CONTROL.
           SELECT MANIFEST ASSIGN TO CARS.
           SELECT WEIGHED  ASSIGN TO WEIGHED.
       DATA DIVISION.
       FILE SECTION.
       FD  MANIFEST RECORDING MODE IS F.
       01  CAR-IN.
           05 CAR-NO             PIC X(8).
           05 FILLER             PIC X.
           05 CAR-GOODS          PIC X(12).
           05 FILLER             PIC X.
           05 CAR-TONS           PIC 9(3)V9.
           05 FILLER             PIC X.
           05 CAR-FROM           PIC X(10).
           05 FILLER             PIC X.
           05 CAR-TO             PIC X(10).
           05 FILLER             PIC X(32).
       FD  WEIGHED RECORDING MODE IS F.
       01  CAR-OUT.
           05 OUT-NO             PIC X(8).
           05 FILLER             PIC X.
           05 OUT-GOODS          PIC X(12).
           05 FILLER             PIC X.
           05 OUT-TONS           PIC 9(3)V9.
           05 FILLER             PIC X.
           05 OUT-FROM           PIC X(10).
           05 FILLER             PIC X.
           05 OUT-TO             PIC X(10).
           05 FILLER             PIC X.
           05 OUT-MARK           PIC X.
           05 FILLER             PIC X(30).
       WORKING-STORAGE SECTION.
       01  WS-EOF                PIC X VALUE "N".
       01  WS-CARS               PIC 9(4) VALUE 0.
       01  WS-HEAVY              PIC 9(4) VALUE 0.
       01  WS-TONS               PIC 9(6)V9 VALUE 0.
       01  WS-LIMIT              PIC 9(3)V9 VALUE 100.0.
       PROCEDURE DIVISION.
       MAIN-LINE.
           OPEN INPUT MANIFEST OUTPUT WEIGHED
           PERFORM UNTIL WS-EOF = "Y"
               READ MANIFEST
                   AT END MOVE "Y" TO WS-EOF
                   NOT AT END PERFORM WEIGH-ONE-CAR
               END-READ
           END-PERFORM
           CLOSE MANIFEST WEIGHED
           DISPLAY "WEIGHIN: " WS-CARS " CARS, " WS-TONS " TONS"
           IF WS-HEAVY > 0
               DISPLAY "WEIGHIN: " WS-HEAVY " OVER THE AXLE LIMIT"
               MOVE 4 TO RETURN-CODE
           END-IF
           GOBACK.
       WEIGH-ONE-CAR.
           ADD 1 TO WS-CARS
           ADD CAR-TONS TO WS-TONS
           MOVE SPACES TO CAR-OUT
           MOVE CAR-NO TO OUT-NO
           MOVE CAR-GOODS TO OUT-GOODS
           MOVE CAR-TONS TO OUT-TONS
           MOVE CAR-FROM TO OUT-FROM
           MOVE CAR-TO TO OUT-TO
           IF CAR-TONS > WS-LIMIT
               MOVE "X" TO OUT-MARK
               ADD 1 TO WS-HEAVY
           ELSE
               MOVE "." TO OUT-MARK
           END-IF
           WRITE CAR-OUT.
