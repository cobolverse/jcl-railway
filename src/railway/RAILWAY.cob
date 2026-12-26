       IDENTIFICATION DIVISION.
       PROGRAM-ID. RAILWAY.
      * The signal box. Called once for every pixel, every frame: it
      * finds the nearest track, platform, signal and car, and lights
      * the pixel the way a CTC panel lights its diagram. The page
      * moves the train; this program only draws where things are.
       DATA DIVISION.
       WORKING-STORAGE SECTION.
       01 TRACK-WIDTH          COMP-1 VALUE 2.2.
          88 TRACK-WIDTH-RANGE VALUE 0.5 THRU 6.
       01 GLOW                 COMP-1 VALUE 0.55.
          88 GLOW-RANGE        VALUE 0 THRU 1.5.
       01 GRID                 COMP-1 VALUE 28.
          88 GRID-RANGE        VALUE 8 THRU 80.
       LOCAL-STORAGE SECTION.
       01 PX                   COMP-1.
       01 PY                   COMP-1.
       01 I                    PIC S9(4) COMP-5.
       01 D                    COMP-1.
       01 BEST                 COMP-1.
       01 BEST-LIT             COMP-1.
       01 AX                   COMP-1.
       01 AY                   COMP-1.
       01 B-X                  COMP-1.
       01 B-Y                   COMP-1.
       01 H                    COMP-1.
       01 QX                   COMP-1.
       01 QY                   COMP-1.
       01 CA                   COMP-1.
       01 SA                   COMP-1.
       01 R                    COMP-1.
       01 G                    COMP-1.
       01 B                    COMP-1.
       01 K                    COMP-1.
       01 A                    COMP-1.
       01 PULSE                COMP-1.
       01 EDGE                 COMP-1.
       LINKAGE SECTION.
       01 FRAME.
          05 SCREEN-W          COMP-1.
          05 SCREEN-H          COMP-1.
          05 CLOCK             COMP-1.
          05 SCALE             COMP-1.
          05 N-SEGS            COMP-1.
          05 N-STATIONS        COMP-1.
          05 N-CARS            COMP-1.
       01 SEGS.
          05 SEG OCCURS 128 TIMES.
             10 SEG-X0         COMP-1.
             10 SEG-Y0         COMP-1.
             10 SEG-X1         COMP-1.
             10 SEG-Y1         COMP-1.
       01 SEGLIT.
          05 SEG-INFO OCCURS 128 TIMES.
             10 SEG-LIT        COMP-1.
             10 SEG-KIND       COMP-1.
       01 STATIONS.
          05 STA OCCURS 32 TIMES.
             10 STA-X          COMP-1.
             10 STA-Y          COMP-1.
             10 STA-STATE      COMP-1.
             10 STA-SIGNAL     COMP-1.
       01 CARS.
          05 CAR OCCURS 96 TIMES.
             10 CAR-X          COMP-1.
             10 CAR-Y          COMP-1.
             10 CAR-ANGLE      COMP-1.
             10 CAR-KIND       COMP-1.
       01 CARLOOK.
          05 CAR-LOOK OCCURS 96 TIMES.
             10 CAR-ALPHA      COMP-1.
             10 CAR-LIGHT      COMP-1.
       01 PIXEL.
          05 PIXEL-X           COMP-1.
          05 PIXEL-Y           COMP-1.
       01 COLOR-OUT.
          05 OUT-R             COMP-1.
          05 OUT-G             COMP-1.
          05 OUT-B             COMP-1.
       PROCEDURE DIVISION USING FRAME SEGS SEGLIT STATIONS CARS
                                CARLOOK PIXEL COLOR-OUT.
       MAIN-LINE.
           MOVE PIXEL-X TO PX
           COMPUTE PY = SCREEN-H - PIXEL-Y
           PERFORM PANEL
           PERFORM DRAW-TRACK
           PERFORM DRAW-STATION VARYING I FROM 1 BY 1
                   UNTIL I > N-STATIONS
           PERFORM DRAW-CAR VARYING I FROM 1 BY 1
                   UNTIL I > N-CARS
           GOBACK.

      *    The panel: dark slate, a faint grid, darker at the edges.
       PANEL.
           COMPUTE R = 0.035 + 0.02 * PY / SCREEN-H
           COMPUTE G = 0.045 + 0.02 * PY / SCREEN-H
           COMPUTE B = 0.055 + 0.025 * PY / SCREEN-H
           COMPUTE K = GRID * SCALE
           COMPUTE QX = FUNCTION ABS(FUNCTION MOD(PX, K) - K / 2)
           COMPUTE QY = FUNCTION ABS(FUNCTION MOD(PY, K) - K / 2)
           COMPUTE D = FUNCTION MAX(QX, QY) - (K / 2 - 0.6 * SCALE)
           IF D > 0
               COMPUTE R = R + 0.012
               COMPUTE G = G + 0.016
               COMPUTE B = B + 0.018
           END-IF
           COMPUTE AX = PX / SCREEN-W - 0.5
           COMPUTE AY = PY / SCREEN-H - 0.5
           COMPUTE K = 1 - 0.55 * (AX * AX + AY * AY)
           COMPUTE OUT-R = R * K
           COMPUTE OUT-G = G * K
           COMPUTE OUT-B = B * K.

      *    Track: the distance to the nearest segment. A lit section
      *    is the route the train has run, in green; ahead of it the
      *    rails are grey.
       DRAW-TRACK.
           MOVE 100000 TO BEST
           MOVE 0 TO BEST-LIT
           MOVE 0 TO A
           PERFORM VARYING I FROM 1 BY 1 UNTIL I > N-SEGS
               COMPUTE AX = PX - SEG-X0(I)
               COMPUTE AY = PY - SEG-Y0(I)
               COMPUTE B-X = SEG-X1(I) - SEG-X0(I)
               COMPUTE B-Y = SEG-Y1(I) - SEG-Y0(I)
               COMPUTE H = (AX * B-X + AY * B-Y)
                         / FUNCTION MAX(B-X * B-X + B-Y * B-Y, 0.0001)
               COMPUTE H = FUNCTION MIN(FUNCTION MAX(H, 0), 1)
               COMPUTE QX = AX - B-X * H
               COMPUTE QY = AY - B-Y * H
               COMPUTE D = FUNCTION SQRT(QX * QX + QY * QY)
               IF D < BEST
                   MOVE D TO BEST
                   MOVE SEG-LIT(I) TO BEST-LIT
                   MOVE SEG-KIND(I) TO A
               END-IF
           END-PERFORM
           COMPUTE K = TRACK-WIDTH * SCALE
           IF A > 1.5
               COMPUTE K = K * 0.7
           END-IF
           COMPUTE EDGE = FUNCTION MAX(0, 1 - FUNCTION MAX(0, BEST - K)
                        / (1.2 * SCALE))
           COMPUTE PULSE = GLOW * FUNCTION EXP(-BEST / (7 * SCALE))
           IF BEST-LIT > 0.5
               COMPUTE R = 0.30
               COMPUTE G = 0.95
               COMPUTE B = 0.62
           ELSE
               COMPUTE R = 0.33
               COMPUTE G = 0.40
               COMPUTE B = 0.46
               COMPUTE PULSE = PULSE * 0.25
           END-IF
           IF A > 2.5
               COMPUTE R = 0.55
               COMPUTE G = 0.34
               COMPUTE B = 0.30
           END-IF
           COMPUTE OUT-R = OUT-R * (1 - EDGE) + R * EDGE + R * PULSE
               * 0.35
           COMPUTE OUT-G = OUT-G * (1 - EDGE) + G * EDGE + G * PULSE
               * 0.35
           COMPUTE OUT-B = OUT-B * (1 - EDGE) + B * EDGE + B * PULSE
               * 0.35.

      *    A station: a platform under the track and a signal lamp in
      *    front of it. STA-STATE: 0 not yet, 1 running, 2 done with
      *    0, 3 done with a return code, 4 abend, 5 bypassed, 6 JCL
      *    error. STA-SIGNAL: 0 dark, 1 green, 2 red, 3 amber.
       DRAW-STATION.
           COMPUTE QX = FUNCTION ABS(PX - STA-X(I)) - 30 * SCALE
           COMPUTE QY = FUNCTION ABS(PY - STA-Y(I) - 13 * SCALE)
                      - 5 * SCALE
           COMPUTE D = FUNCTION MAX(QX, QY)
           EVALUATE TRUE
               WHEN STA-STATE(I) < 0.5
                   MOVE 0.20 TO R MOVE 0.24 TO G MOVE 0.28 TO B
               WHEN STA-STATE(I) < 1.5
                   COMPUTE PULSE = 0.6 + 0.4 * FUNCTION SIN(CLOCK * 9)
                   COMPUTE R = 0.95 * PULSE
                   COMPUTE G = 0.85 * PULSE
                   COMPUTE B = 0.40 * PULSE
               WHEN STA-STATE(I) < 2.5
                   MOVE 0.25 TO R MOVE 0.85 TO G MOVE 0.55 TO B
               WHEN STA-STATE(I) < 3.5
                   MOVE 0.98 TO R MOVE 0.72 TO G MOVE 0.22 TO B
               WHEN STA-STATE(I) < 4.5
                   COMPUTE PULSE = 0.55 + 0.45 * FUNCTION SIN(CLOCK * 6)
                   COMPUTE R = 1.0 * PULSE
                   COMPUTE G = 0.22 * PULSE
                   COMPUTE B = 0.25 * PULSE
               WHEN STA-STATE(I) < 5.5
                   MOVE 0.30 TO R MOVE 0.31 TO G MOVE 0.34 TO B
               WHEN OTHER
                   COMPUTE PULSE = 0.5 + 0.5 * FUNCTION SIN(CLOCK * 12)
                   COMPUTE R = 1.0 * PULSE
                   COMPUTE G = 0.1 * PULSE
                   COMPUTE B = 0.6 * PULSE
           END-EVALUATE
           PERFORM BLEND-SHAPE
      *    The signal lamp, left of the platform, on a short post.
           COMPUTE AX = PX - STA-X(I) + 42 * SCALE
           COMPUTE AY = PY - STA-Y(I) + 16 * SCALE
           COMPUTE QX = FUNCTION ABS(AX) - 0.8 * SCALE
           COMPUTE QY = FUNCTION ABS(AY - 9 * SCALE) - 9 * SCALE
           COMPUTE D = FUNCTION MAX(QX, QY)
           MOVE 0.25 TO R MOVE 0.28 TO G MOVE 0.31 TO B
           PERFORM BLEND-SHAPE
           COMPUTE D = FUNCTION SQRT(AX * AX + AY * AY) - 4.2 * SCALE
           EVALUATE TRUE
               WHEN STA-SIGNAL(I) < 0.5
                   MOVE 0.12 TO R MOVE 0.13 TO G MOVE 0.15 TO B
               WHEN STA-SIGNAL(I) < 1.5
                   MOVE 0.25 TO R MOVE 1.0 TO G MOVE 0.45 TO B
               WHEN STA-SIGNAL(I) < 2.5
                   MOVE 1.0 TO R MOVE 0.18 TO G MOVE 0.18 TO B
               WHEN OTHER
                   MOVE 1.0 TO R MOVE 0.70 TO G MOVE 0.15 TO B
           END-EVALUATE
           PERFORM BLEND-SHAPE
           IF STA-SIGNAL(I) > 0.5
               COMPUTE K = 0.9 * FUNCTION EXP(-FUNCTION MAX(D, 0)
                         / (5 * SCALE))
               COMPUTE OUT-R = OUT-R + R * K * 0.5
               COMPUTE OUT-G = OUT-G + G * K * 0.5
               COMPUTE OUT-B = OUT-B + B * K * 0.5
           END-IF.

      *    A car: a box turned to its angle. The engine is longer and
      *    has a lamp. CAR-KIND picks the colour: 1 engine, 2 a data
      *    set read, 3 a new one cataloged, 4 temporary, 5 SYSOUT,
      *    6 in-stream cards, 7 deleted, 8 a library, 9 kept but not
      *    cataloged.
       DRAW-CAR.
           IF CAR-ALPHA(I) > 0.01
               COMPUTE CA = FUNCTION COS(CAR-ANGLE(I))
               COMPUTE SA = FUNCTION SIN(CAR-ANGLE(I))
               COMPUTE AX = PX - CAR-X(I)
               COMPUTE AY = PY - CAR-Y(I)
               COMPUTE QX = AX * CA + AY * SA
               COMPUTE QY = AY * CA - AX * SA
               IF CAR-KIND(I) < 1.5
                   COMPUTE H = 15 * SCALE
               ELSE
                   COMPUTE H = 12 * SCALE
               END-IF
               COMPUTE D = FUNCTION MAX(FUNCTION ABS(QX) - H,
                           FUNCTION ABS(QY) - 5.5 * SCALE)
                           - 1.5 * SCALE
               EVALUATE TRUE
                   WHEN CAR-KIND(I) < 1.5
                       MOVE 0.98 TO R MOVE 0.70 TO G MOVE 0.20 TO B
                   WHEN CAR-KIND(I) < 2.5
                       MOVE 0.30 TO R MOVE 0.56 TO G MOVE 0.98 TO B
                   WHEN CAR-KIND(I) < 3.5
                       MOVE 0.30 TO R MOVE 0.88 TO G MOVE 0.52 TO B
                   WHEN CAR-KIND(I) < 4.5
                       MOVE 0.72 TO R MOVE 0.45 TO G MOVE 0.98 TO B
                   WHEN CAR-KIND(I) < 5.5
                       MOVE 0.96 TO R MOVE 0.92 TO G MOVE 0.78 TO B
                   WHEN CAR-KIND(I) < 6.5
                       MOVE 0.30 TO R MOVE 0.88 TO G MOVE 0.88 TO B
                   WHEN CAR-KIND(I) < 7.5
                       MOVE 0.98 TO R MOVE 0.32 TO G MOVE 0.32 TO B
                   WHEN CAR-KIND(I) < 8.5
                       MOVE 0.86 TO R MOVE 0.60 TO G MOVE 0.30 TO B
                   WHEN OTHER
                       MOVE 0.55 TO R MOVE 0.56 TO G MOVE 0.62 TO B
               END-EVALUATE
      *        A temporary car is striped, so it reads as passing.
               IF CAR-KIND(I) > 3.5 AND CAR-KIND(I) < 4.5
                   IF FUNCTION MOD(QX + QY + 400, 6 * SCALE)
                      < 3 * SCALE
                       COMPUTE R = R * 0.6
                       COMPUTE G = G * 0.6
                       COMPUTE B = B * 0.6
                   END-IF
               END-IF
      *        A seam down the middle, as on a boxcar.
               IF FUNCTION ABS(QX) < 0.6 * SCALE AND CAR-KIND(I) > 1.5
                   COMPUTE R = R * 0.55
                   COMPUTE G = G * 0.55
                   COMPUTE B = B * 0.55
               END-IF
               COMPUTE R = R * (0.75 + 0.5 * CAR-LIGHT(I))
               COMPUTE G = G * (0.75 + 0.5 * CAR-LIGHT(I))
               COMPUTE B = B * (0.75 + 0.5 * CAR-LIGHT(I))
               COMPUTE K = CAR-ALPHA(I)
               COMPUTE EDGE = FUNCTION MAX(0, FUNCTION MIN(1,
                              0.5 - D / (1.2 * SCALE))) * K
               COMPUTE OUT-R = OUT-R * (1 - EDGE) + R * EDGE
               COMPUTE OUT-G = OUT-G * (1 - EDGE) + G * EDGE
               COMPUTE OUT-B = OUT-B * (1 - EDGE) + B * EDGE
               IF CAR-KIND(I) < 1.5
      *            The engine's headlamp throws light ahead of it.
                   COMPUTE B-X = QX - 17 * SCALE
                   COMPUTE D = FUNCTION SQRT(B-X * B-X + QY * QY)
                   IF B-X > -2 * SCALE
                       COMPUTE A = FUNCTION EXP(-D / (14 * SCALE))
                                 * 0.6 * K
                       COMPUTE OUT-R = OUT-R + A
                       COMPUTE OUT-G = OUT-G + A * 0.85
                       COMPUTE OUT-B = OUT-B + A * 0.55
                   END-IF
               END-IF
               IF CAR-LIGHT(I) > 0.5
                   COMPUTE A = 0.35 * FUNCTION EXP(-FUNCTION MAX(D, 0)
                             / (6 * SCALE)) * K
                   COMPUTE OUT-R = OUT-R + R * A
                   COMPUTE OUT-G = OUT-G + G * A
                   COMPUTE OUT-B = OUT-B + B * A
               END-IF
           END-IF.

      *    Paint R G B where D is below zero, with a soft edge.
       BLEND-SHAPE.
           COMPUTE EDGE = FUNCTION MAX(0, FUNCTION MIN(1,
                          0.5 - D / (1.2 * SCALE)))
           COMPUTE OUT-R = OUT-R * (1 - EDGE) + R * EDGE
           COMPUTE OUT-G = OUT-G * (1 - EDGE) + G * EDGE
           COMPUTE OUT-B = OUT-B * (1 - EDGE) + B * EDGE.
