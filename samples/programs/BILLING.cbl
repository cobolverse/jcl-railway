       IDENTIFICATION DIVISION.
       PROGRAM-ID. BILLING.
      * Freight bills. The tariff is read into a table first, then
      * each weighed car is charged its tons times its goods' rate.
      * A car whose goods have no rate is billed nothing and the
      * step ends with return code 8.
       ENVIRONMENT DIVISION.
       INPUT-OUTPUT SECTION.
       FILE-CONTROL.
           SELECT TARIFF-FILE ASSIGN TO TARIFF.
           SELECT CAR-FILE    ASSIGN TO WEIGHED.
           SELECT BILL-FILE   ASSIGN TO BILLS.
       DATA DIVISION.
       FILE SECTION.
       FD  TARIFF-FILE.
       01  TARIFF-REC.
           05 TR-GOODS           PIC X(12).
           05 FILLER             PIC X.
           05 TR-RATE            PIC 9(3)V99.
           05 FILLER             PIC X(62).
       FD  CAR-FILE.
       01  CAR-REC.
           05 CAR-NO             PIC X(8).
           05 FILLER             PIC X.
           05 CAR-GOODS          PIC X(12).
           05 FILLER             PIC X.
           05 CAR-TONS           PIC 9(3)V9.
           05 FILLER             PIC X(54).
       FD  BILL-FILE.
       01  BILL-LINE.
           05 BL-NO              PIC X(8).
           05 FILLER             PIC X(2).
           05 BL-GOODS           PIC X(12).
           05 FILLER             PIC X(2).
           05 BL-TONS            PIC ZZ9.9.
           05 FILLER             PIC X(2).
           05 BL-RATE            PIC ZZ9.99.
           05 FILLER             PIC X(2).
           05 BL-CHARGE          PIC $$$,$$9.99.
           05 FILLER             PIC X(2).
           05 BL-NOTE            PIC X(29).
       WORKING-STORAGE SECTION.
       01  WS-EOF                PIC X VALUE "N".
       01  WS-RATES.
           05 WS-RATE-ROW OCCURS 20.
              10 WS-R-GOODS      PIC X(12).
              10 WS-R-RATE       PIC 9(3)V99.
       01  WS-NRATES             PIC S9(4) COMP-5 VALUE 0.
       01  WS-I                  PIC S9(4) COMP-5 VALUE 0.
       01  WS-FOUND              PIC X VALUE "N".
       01  WS-RATE               PIC 9(3)V99 VALUE 0.
       01  WS-CHARGE             PIC 9(6)V99 VALUE 0.
       01  WS-TOTAL              PIC 9(7)V99 VALUE 0.
       01  WS-UNBILLED           PIC 9(4) VALUE 0.
       PROCEDURE DIVISION.
       MAIN-LINE.
           OPEN INPUT TARIFF-FILE
           PERFORM UNTIL WS-EOF = "Y"
               READ TARIFF-FILE
                   AT END MOVE "Y" TO WS-EOF
                   NOT AT END
                       ADD 1 TO WS-NRATES
                       MOVE TR-GOODS TO WS-R-GOODS(WS-NRATES)
                       MOVE TR-RATE TO WS-R-RATE(WS-NRATES)
               END-READ
           END-PERFORM
           CLOSE TARIFF-FILE
           MOVE "N" TO WS-EOF
           OPEN INPUT CAR-FILE OUTPUT BILL-FILE
           PERFORM UNTIL WS-EOF = "Y"
               READ CAR-FILE
                   AT END MOVE "Y" TO WS-EOF
                   NOT AT END PERFORM BILL-ONE-CAR
               END-READ
           END-PERFORM
           MOVE SPACES TO BILL-LINE
           MOVE "TOTAL" TO BL-NO
           MOVE WS-TOTAL TO BL-CHARGE
           WRITE BILL-LINE
           CLOSE CAR-FILE BILL-FILE
           DISPLAY "BILLING: " WS-NRATES " RATES, TOTAL " WS-TOTAL
           IF WS-UNBILLED > 0
               DISPLAY "BILLING: " WS-UNBILLED " CARS HAVE NO RATE"
               MOVE 8 TO RETURN-CODE
           END-IF
           GOBACK.
       BILL-ONE-CAR.
           MOVE "N" TO WS-FOUND
           MOVE 0 TO WS-RATE
           PERFORM VARYING WS-I FROM 1 BY 1 UNTIL WS-I > WS-NRATES
               IF WS-R-GOODS(WS-I) = CAR-GOODS
                   MOVE WS-R-RATE(WS-I) TO WS-RATE
                   MOVE "Y" TO WS-FOUND
               END-IF
           END-PERFORM
           COMPUTE WS-CHARGE ROUNDED = CAR-TONS * WS-RATE
           ADD WS-CHARGE TO WS-TOTAL
           MOVE SPACES TO BILL-LINE
           MOVE CAR-NO TO BL-NO
           MOVE CAR-GOODS TO BL-GOODS
           MOVE CAR-TONS TO BL-TONS
           MOVE WS-RATE TO BL-RATE
           MOVE WS-CHARGE TO BL-CHARGE
           IF WS-FOUND = "N"
               MOVE "NO RATE FOR THESE GOODS" TO BL-NOTE
               ADD 1 TO WS-UNBILLED
           END-IF
           WRITE BILL-LINE.
