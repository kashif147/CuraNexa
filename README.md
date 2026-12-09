# CuraNexa (prototype)

Cloud, multi-tenant Irish primary care platform: GP practice, GP Out of Hours, and later a patient app and a GP tablet app.

> **Prototype.** Synthetic patients only. National integrations are simulated and labelled. Access checks run in the browser as **mock policy enforcement**, not production security. Not GPIT accredited. Not for clinical use.

## Current approach: frontend first

The web staff app is built first. Each screen calls domain services grouped the way the future microservices will be (org, patient, scheduling, OOH, clinical, finance). Data is kept in the browser (`localStorage`), so workflows are persistent and connected. Each group later moves behind its own service (MongoDB system of record, RabbitMQ events, PostgreSQL reporting read models) without changing the screens.

Stack: React 19, TypeScript, Vite, Ant Design (same UI library as ProjectShell), Vitest.

Staff sign-in reuses ProjectShell user-service when `VITE_PS_*` variables are set; otherwise a clearly labelled demo switcher picks the organisation, user and role.

## Run

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # domain tests, tagged with requirement IDs
npm run build
```

To reset demo data, clear the site's local storage (`cnx-db-v1`).

## What works now

| Area | Screens | Requirements |
|---|---|---|
| Shell | Role-based navigation per organisation mode, demo org/role switcher, design tokens | 21 |
| Patients | Search, register, chart, encounter | 03, 05 |
| Diaries | Multi-column day diary mixing named clinician, shared practice pool, resource clinic, bloods clinic and treatment centre diaries; booking drawer | 04 SCH-04/05/07 |
| Arrival board | Arrive, DNA, allocate pooled bookings, call in, complete; waiting from actual arrival | 04 SCH-07 |
| Waiting list | Add with authorised priority, offer free slot (competing offers expire atomically), accept/decline, remove with reason | 04-FR-02/04 |
| Bloods | Bloods clinic list, "order missing" flag, link lab orders | 05 BLD-01 |
| OOH call intake | Capture call, send to nurse queue, or direct transmit to a centre with or without an appointment where the provider profile allows (off for WestDoc; never for Emergency) | 06, OOH FR-01..04, OOH-AT21..23 |
| OOH shared queues | Nurse, despatch, centre, GP and tracking queues filtered across centres; case drawer with lock, arrive, DNA, despatch to centre or mobile GP, start consultation, timeline | 04-FR-05, 06 |
| Mobile GP dispatch | Each GP's current and next centre from the roster, coverage, consultation in progress, assigned visits; a GP cannot be in two consultations at once | 04, 17 |

Screens not built yet show their planned phase and requirement IDs in the navigation.

Key scheduling rules (see `src/domain/services/scheduling.ts`): a diary owns availability, not clinical ownership; a pooled booking is assigned to a person only by explicit allocation; a clinician is never in two bookings at once across all diaries and sites; a bloods appointment is not a laboratory order.

## Demo organisations

Riverside and Harbour (GP practices), ShannonDoc, SouthDoc and WestDoc profiles (OOH co-ops), Lakeside (hybrid). All fictional.
