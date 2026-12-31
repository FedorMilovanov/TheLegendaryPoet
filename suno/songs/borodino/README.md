# Бородино — М. Ю. Лермонтов

**Статус:** AUDIT / REMAKE PLANNING. Исходный трек уже существует и опубликован на YouTube; эта работа готовит отдельную, улучшенную версию. В ходе аудита выполнены контролируемые V6 Cover, instrumental, speech, remaster, pronunciation и mashup эксперименты. Ни один новый дубль не принят как финальный ремейк. Публикация и изменения существующего YouTube-релиза не выполнялись.

**Обновление 08.12.2026:** вышеприведённый статус описывает исторический аудит ремейка, а не текущую очередь. Владелец подтвердил выпуск музыкальной киноверсии на YouTube (#677); точный опубликованный audio/video asset и байты мастер-файла для сайта здесь не сверены. Не запускать повторные генерации выпущенного мастера без новой задачи. Статья и MP3 для сайта ведутся отдельно.

## Baseline и версии

- Baseline — пользовательский Suno master от 24.11.2025, длительность 289.881 s (4:49.881). Точная публичная запись Suno найдена 24.12.2026: clip ID `4a3108ab-f224-43d9-b7d8-fe14b4376b62`, [Бородино](https://suno.com/song/4a3108ab-f224-43d9-b7d8-fe14b4376b62). Приватный проектный Space по-прежнему хранит рабочие stems и аранжировочные журналы; побайтное соответствие записи звуку опубликованного YouTube-фильма ещё не установлено.
- V6 — целевая модель ремейка. Модель исходника не установлена: API readback основного clip не вернул поле `model`.
- Есть ранние варианты от 08.11.2025, включая V5. Они reference-материал, но не заменяют выбранный baseline.
- Текущая рабочая редакция — W08 / P09 в приватном проектном Space; W05–W07 и P08 — архивные снимки. Это не утверждённый мастер аудио.

## Защищённая структура повторов

**Не удалять, не схлопывать и не нормализовать утверждённые повторы без явного решения владельца.** Согласованные исключения фиксировать в текущем MASTER и карте аранжировки; архивные снимки оставлять неизменными.

- Первый рефрен после второй строфы: две полные доставки — ведущий голос и отдельный хоровой ответ.
- Финальная реприза: три полные доставки подряд.
- Интерлюдия сохраняет ответ после строки о передаче Французу, два последовательных исполнения строки о памяти России, echo после строки о дне Бородина, короткий backing response после начала строфы и финальную реплику с echo.
- **Явное решение владельца 03.12.2026:** отдельную подпевку «Москва» после строки о пожаре удалить. Авторское слово внутри строки сохранить. Не возвращать эту подпевку в Lyrics, Style или режиссёрских cues: модель склонна размножать её по треку.
- В последнем echo есть неразрешённое расхождение между слоями относительно частицы «б»: lead stem может опускать её, backing stem слышит её слабо. До человеческой сверки сохранять оба слоя и не править Lyrics по одному автоматическому ответу.
- В основной строфе о наступлении сумерек фраза «Вот смерклось» находится в backing vocal, пока lead начинает следующую строку. Это перекрытие партий, а не основание удалять строку.
- Сохранять `[Intro]`, `[Interlude]`, `[Outro]`, порядок строф, утверждённые echoes/ad-libs и самостоятельные повторы с учётом зафиксированного исключения.

Полная карта, точные таймкоды и идентификаторы stems хранятся в приватном handoff-досье.

## Фонетический аудит: что уже проверено

Ранние автоматические ответы ошибочно помечали несколько нормативных форм как дефекты. После повторной проверки изолированного лид-вокала и словарей эти false positives сняты.

- `ки́вер` — нормативное ударение на первом слоге; прежняя пометка «киве́р» ошибочна.
- `зау́тра` — словарная форма; не исправлять.
- `карте́чь` / `карте́чи` — нормативное ударение на Е; мелодическое выделение первого слога не равно лексическому ударению.
- `реду́т` — ударение на конечном У.
- `па́ла` — ударение на первом А.
- `ле́са` в значении родительного единственного числа от «лес» — первый слог.
- `по́ля` в значении родительного единственного числа от «поле» — первый слог; проверены все три появления.
- `знамена́` — историческая авторская акцентуация, подтверждаемая академическим ПСС 1989; не заменять на современное «знамёна».
- `о́тдали` — допустимый нормативный вариант.

Автоматические аудио-проверки не являются окончательной фонетической сертификацией. В отдельных новых дублях выявлены проблемы артикуляции, сокращения текста и незавершённые окончания.

## Raw readback: повреждения метаданных не равны дефектам аудио

В сыром Suno readback были повреждены отдельные фрагменты: лишнее «спа» перед «спалённая», искажение названия места сражения, слипшиеся строки, смешение «Все/Всё», испорченное начало слова «зашевелилось», лишние согласные в «пёстрыми значками», лишнее «сь.» после «смерклось», чрезмерные заглавные гласные и странные знаки ударения.

Отдельные проверки вокала не подтвердили, что все эти повреждения действительно спеты. Не исправлять звук только по ошибке метаданных.

## Следующая работа

1. Человечески сверить финальное echo и частицу «б» в lead/backing.
2. Пройти полный трек от начала до конца, подтвердить каждый повтор и ответ.
3. Зафиксировать Lyrics MASTER после владельческой проверки, не размечая ударениями каждое слово.
4. Подготовить несколько действительно разных музыкальных концепций, а не косметические перестановки жанров. Для честного сравнения использовать один locked Lyrics MASTER.
5. Сохранять каждую генерацию отдельным потомком исходника; не затирать baseline.

## Будущая статья The Legendary Poet

Статья о «Бородино» — отдельная будущая editorial/research lane, ещё не начатая. Для неё потребуются первичные и академические источники: история создания и публикации стихотворения, контекст 1812 года, проверка исторических деталей и точные границы интерпретации. Suno readback, AI-описания и музыкальная драматургия не являются историческими источниками.

## Публичные источники для фонетики и текста

- [Лермонтов, «Бородино», Полное собрание стихотворений, 1989](https://ru.wikisource.org/wiki/Бородино_(Лермонтов)/ПСС_1989_(ВТ:Ё)) — в частности, историческая форма «знамена́».
- [М. В. Зарва, «Русское словесное ударение», К — ки́вер](https://azbyka.ru/otechnik/Spravochniki/russkoe-slovesnoe-udarenie/16).
- [М. В. Зарва, «Русское словесное ударение», З — зау́тра](https://azbyka.ru/otechnik/Spravochniki/russkoe-slovesnoe-udarenie/13).
- [М. В. Зарва, «Русское словесное ударение», О — о́тдали / отдана́](https://azbyka.ru/otechnik/Spravochniki/russkoe-slovesnoe-udarenie/20).
- [ИПС орфографического комментирования русского словаря](https://oross.ruslang.ru/abc/part?end=4825&start=4525) — академический пример строки «Заутра бой затеять новый».
- [Малый академический словарь: ки́вер](https://my-dict.ru/dic/malyy-akademicheskiy-slovar/437160-kiver/).
- [Малый академический словарь: карте́чь](https://my-dict.ru/dic/malyy-akademicheskiy-slovar/).

Точные приватные Lyrics, Suno IDs, stems и полный аудио-журнал в публичный Git не переносить.


## Pronunciation experiments and Suno moderation

A controlled V6 test on short, newly written Russian diagnostic lines compared ordinary Cyrillic with selective phonetic respelling. The tests did **not** justify a full phonetic rewrite:

- Ordinary spelling with a stress mark was sometimes followed and sometimes ignored in a short two-take sample.
- Respelling unstressed vowels could make reductions more explicit, but did not consistently improve natural Russian diction; one take showed non-native consonant coloring.
- A one-word `Масква́` test produced the expected final stress, but ordinary `Москва́` also worked in a control take. No reliable improvement was established.
- Keep the MASTER in standard Cyrillic. Add acute marks only where a genuine lexical-stress risk is established. Consider a nonstandard spelling only after a repeated, audio-confirmed error and a controlled A/B proves a stable improvement. Never use respelling, homoglyphs, inserted symbols or phonetic cloaking to evade moderation.

The full W05 Cover attempt and a separate plain-text Speech attempt were both rejected by Suno's copyright moderation with the same message. This shows the issue is not simply the Cover endpoint or accent marks. The poem is public domain, but the platform's filter is still blocking it; do not disguise the text to force acceptance.

Several V6 instrumental covers were tested as possible backing tracks. The source is 130 BPM, 4/4, C minor; generated instrumentals measured approximately 140.5–143.5 BPM and had differing section maps. They are not approved for direct overlay of the original vocal stem without substantial time-stretching and manual alignment.

An official reference-audio remaster test generated unrelated English lyrics rather than preserving the source performance. It is rejected as a remake workflow. No generated take is currently accepted as a finished Borodino remake.


## Vocal/instrumental mashup test

An official V6 mashup of the existing vocal and instrumental stems was also tested. It did not preserve the source arrangement: one take was shortened and contained only a brief vocal passage; the longer take retained Russian-sounding lead and wordless choir but lost the first refrain response and reduced the three-part final refrain to one complete delivery. The interlude echo was also absent or unclear. The mashup route is therefore rejected for exact remakes. No generated take is accepted as a finished remake; the original remains the only approved full performance.

## Точечная режиссура и организация экспериментов

- V6 Cover может наследовать особенности артикуляции исходника; проблемные согласные проверять по аудио, а не только по написанию. Не путать музыкальный акцент с лексическим ударением.
- Полевой барабан и деликатное эхо хоровых ответов дали перспективную звуковую окраску, однако ни один из проверенных R07–R08 не принят как полный мастер. Полнота текста и завершённое окончание важнее декоративных эффектов.
- Новые звуковые акценты привязывать к смыслу строк. Французские фоновые голоса, военная флейта, тишина бивака и скорбная виолончель — отдельные художественные гипотезы, не утверждённые изменения авторского текста. Не выдавать придуманные реплики за документальные свидетельства.
- Все генерации конкретной песни направлять в её отдельный Suno workspace; историю тестов, принятые и отклонённые решения хранить в проектном досье. Точные payloads и идентификаторы — в приватном Space.
- Текущая техническая пауза: никакой новой генерации до возобновления владельцем.

## P10 pronunciation and ending tests (03.12.2026)

- Do not use the Latin phonetic form `s-khvat-kee` again as the default: R07/R08 audio did not reliably restore the initial [s]. Next test is ordinary Cyrillic `схватки`; if stress is wrong, `схва́тки`; only then try `с-хва́тки` as a controlled fallback. Judge the full phrase «Ведь были ж схватки боевые», especially the [s] after «ж».
- Keep Russian lyrics in Cyrillic by default. Mark stress only in genuinely risky words; use minimal, isolated changes. Avoid wholesale Latin transliteration when it worsens consonant articulation.
- In «Про день Бородина!», dictionary stress is **Бородина́** (genitive of Бородино́). Do not stress the first syllable. Test A: Cyrillic `Бородина́`; test B only if the first unstressed О remains unnaturally full: phonetic-only `Бародина́` (not standard spelling). This is a pronunciation experiment, not an accepted lyric edit.
- Final 25-second listen: R03 has dense choir, strings, brass and cinematic percussion; a thick guitar wall over the chorus would crowd it. The tail opens after choir/brass drop. R07-B ending is comparatively sparse. First-choice test: one low, mournful solo cello legato phrase in the final sparse tail after the last sung words. Keep a thick sustained electric-guitar power chord as a separate optional rock-outro test, not combined with cello.
- These are candidate tests only. W08/P09 remains unchanged; no new generation was run in this review.


## Metadata-only source verification — 24.12.2026

Эта запись относится к ролику продолжительностью 4 мин 50 с. Фестивальная версия продолжительностью 6 мин 27 с требует отдельной сверки звуковой дорожки и субтитров.

- Suno library record: **Бородино**, clip ID `4a3108ab-f224-43d9-b7d8-fe14b4376b62`; created `2025-11-24T11:11:56.421Z`; duration `289.8810208333 s` (`4:49.881`); status `complete`; visibility `public`; owner-liked. Public record: https://suno.com/song/4a3108ab-f224-43d9-b7d8-fe14b4376b62.
- The corresponding released long-form YouTube film is now identified: [Бородино ⚔️ Михаил Лермонтов](https://www.youtube.com/watch?v=L5R0QgwMsgY), video ID `L5R0QgwMsgY`, published `2025-11-24T11:47:42Z`, duration `PT4M50S` (290 seconds as displayed by YouTube). Its publication date matches the Suno source date, and its displayed duration differs from the Suno source's exact duration by only 0.119 seconds. This is strong metadata-level evidence that this is the original release associated with the 24-Nov-2025 Suno master, but **not** a byte-for-byte audio comparison; do not state that the soundtrack has been proven identical.
- A timed English transcript was retrievable for the YouTube film through vidIQ. It includes the poem's translated lines with timestamps, but the result does not identify whether the track is creator-uploaded, auto-translated or otherwise generated. It also has gaps (e.g. 3:32 to 4:29) and does not prove a complete, correctly timed subtitle file for all spoken/sung content. Treat it as a lead, not accepted festival subtitle evidence. The Russian video description contains the full 98-line poem text, but that is not a subtitle track.
- The Suno `metadata.lyrics` field for this clip is not a clean transcript: it contains phonetic respellings and damaged tokens, and includes Intro/Interlude repetitions. It is not authoritative poem text, not a verified performance transcript, and not a timed subtitle file. Use the canonical poem text and a separately verified dialogue list/subtitle track.
- The Suno library also contains December 2026 R01–R19 and M01 experimental/remake entries. They are not approved replacements for the 24.11.2025 baseline. This audit grants no permission for new generation, remastering, remixing, export, upload or replacement of the released master.
- This was metadata retrieval only: no audio was generated or modified, no YouTube release was changed, and no local archive files were overwritten.
