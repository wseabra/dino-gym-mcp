# Gym MCP — Workout Tracker PWA & AI Coach

Microserviço compatível com o **Dino Service Contract v1** para acompanhamento pessoal de treinos de academia (PWA Mobile-First offline-first no Android via `/apps/gym/`) e coaching/análise de desempenho por IA via MCP (`gym__*` no `dino-mcp`).

## Recursos
- **PWA Android Offline-First:** registro rápido de séries, coluna "Anterior", cronômetro de descanso com áudio/vibração, Wake Lock e fila offline idempotente.
- **MCP AI Coach (16 tools):** montagem/ajuste de rotinas (`save_routine`), análise de volume semanal por grupo muscular e detecção de platôs (`analyze_performance`), histórico de exercícios e 1RM estimado (`get_exercise_history`), perfil persistente do atleta (`update_athlete_profile`) e medidas corporais.
- **Compatível com Hevy CSV:** importação idempotente de `workout_data.csv` e `measurement_data.csv` (inclusive datas em PT-BR) e exportação no mesmo formato.

## Desenvolvimento Local
```bash
npm install
npm run typecheck
npm run build
npm test
```
