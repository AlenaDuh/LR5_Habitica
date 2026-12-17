# ЛР5. Нагрузочное тестирование Habitica

Объект — локальный Habitica из ЛР4. Скрипт разрешает только `localhost` и `127.0.0.1`. Он создаёт отдельный учебный аккаунт на каждый прогон. Регистрация и вход готовят данные и не входят в расчёт порогов нагрузки.

## Сценарии

| Сценарий | Запросы за итерацию | Проверка |
|---|---|---|
| `listHabits` | `GET /tasks/user?type=habits` | HTTP 200 и массив `data` |
| `profileAndTodos` | `GET /user` → `GET /tasks/user?type=todos` | HTTP 200, совпадение ID профиля, массив `data` списка задач |

Оба сценария стартуют с одной и той же частотой итераций. В трёх HTTP-запросах каждой пары итераций один относится к первому сценарию и два ко второму. При 5 итерациях/с на сценарий суммарная цель — 15 HTTP-запросов/с.

| Профиль | Разгон | Удержание | Цель |
|---|---|---|---|
| `load` | 30 с | 3 мин | 15 RPS |
| `stress` | По 15 с перед ступенью | По 40 с | 15 → 30 → 45 → 60 RPS |

Для `load` k6 заранее выделяет 12 VU на каждый сценарий, максимум 30. Для `stress` — 45 и 90 соответственно. VU обеспечивают запуск заданного числа итераций в секунду. Это техническая ёмкость генератора, а не число отдельных аккаунтов.

## Как повторить на Windows

1. Открой Docker Desktop и запусти тот же стенд Habitica из ЛР4. Если контейнеры остановлены, из папки проекта ЛР4 выполни `docker compose --project-directory .habitica up -d server`.
2. Проверь API из PowerShell. Команда должна вывести `200`.

```powershell
curl.exe --fail --silent --show-error --output NUL --write-out "%{http_code}\n" http://127.0.0.1:3000/api/v3/content
```

3. Установи k6. Если команда `k6` после установки не найдена, открой новое окно PowerShell.

```powershell
winget install k6 --source winget
k6 version
```

4. Открой PowerShell в распакованной папке ЛР5, где находится `habitica-load.js`. Выполни команды по одной. Дождись завершения `load`, прежде чем запускать `stress`.

```powershell
New-Item -ItemType Directory -Force results | Out-Null
k6 run -e PROFILE=smoke .\habitica-load.js
k6 run -e PROFILE=load --out json=results/load-samples.json.gz .\habitica-load.js
k6 run -e PROFILE=stress --out json=results/stress-samples.json.gz .\habitica-load.js
```

`smoke` — короткая проверка подключения. Профили `load` и `stress` идут около 4 минут каждый. По окончании выводятся фактический RPS, p95, p99, доля ошибок и итог порогов по каждой ступени. Отчёт сохраняется в `results/load.json` и `results/stress.json`. Снимок этой сводки можно показать на защите.

## Критерии приёмки

На каждой ступени удержания p95 ≤ 2 000 мс, доля HTTP-ошибок < 1%, доля пройденных проверок ≥ 99%, достигнутый RPS ≥ 95% задания. За профиль допустимо 0 пропущенных итераций. Разгон и подготовка учётной записи в результаты ступеней не входят. Код выхода k6 `99` означает, что нарушен хотя бы один порог. Для стресс-теста это результат измерения, который нужно разобрать по ступеням.

Данные в `evidence/` получены на отдельном Linux-стенде с той же версией Habitica. При повторе на Windows задержки могут отличаться. В `evidence/metrics.csv` собрана сводка по ступеням. Сырые метрики k6 сохранены в `evidence/load-samples.json.gz` и `evidence/stress-samples.json.gz`.

[Документация k6](https://grafana.com/docs/k6/latest/) · [Установка k6](https://grafana.com/docs/k6/latest/set-up/install-k6/)
