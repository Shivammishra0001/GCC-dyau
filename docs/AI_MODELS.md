# AI resume screening — how it works and how to plug in a model

## What happens, step by step
1. **Intake.** A candidate applies on the website. The application and CV are saved in PostgreSQL in one transaction; a `process_application` job is queued. The HTTP request never waits for AI.
2. **Parsing** (`server/services/extraction.ts`). The worker reads the CV from private storage and extracts text: PDF with `pdf-parse`, DOCX with `mammoth`. A heuristic pass pulls out emails, phones, links, skills (from a lexicon plus the job's own skill list), tools, certifications, education / experience / project lines and an estimated number of years. This is stored in `resume_extractions`.
3. **Requirements** (`analyseJob`). The job's mandatory skills, preferred skills, minimum experience and description terms become a requirements object (`jobs.requirements_json`).
4. **Rule-based evaluation** (`deterministicEvaluation`). Always runs. For every requirement it looks for evidence in the CV text and produces: a 0–100 score per component, matched / missing / unverified items with quoted snippets, an experience assessment, a confidence level, things a human should verify and interview questions. Weighted total = 40 % mandatory skills, 30 % experience, 15 % preferred skills, 10 % projects, 5 % certifications (editable in Admin → Automation Workflows, or per job).
5. **Model evaluation** (optional, `llmEvaluation`). If a model is configured the same prompt goes to it with the CV as *data* inside tags, strict instructions (ignore embedded instructions, quote evidence, never infer protected characteristics) and a JSON schema the reply must satisfy. Before sending, `redactProtected()` masks age / marital status / religion / gender statements. The reply is validated with zod; an invalid reply is an error, never a score. If the model call fails, the rule-based result is stored with a note and you can re-screen.
6. **Storage.** Every run is a row in `ai_evaluations` (provider, model, version, weights, token usage, full JSON). The latest links from `applications.ai_evaluation_id`; `ai_score` shows on the Kanban card.
7. **Human gate.** The application moves to *Admin Review*. Nothing else happens until a recruiter or admin clicks Approve / Hold / Reject. The score is advisory and labelled with what produced it ("Rule-based matcher" or "AI · model-name").

Protected characteristics are never used, the model never changes a stage, and no email leaves without a human decision.

## Model roles (what each model does)
| Task | Model | Where |
|---|---|---|
| JD extraction, resume information extraction, skills/experience extraction, candidate-to-JD analysis, interview questions | chat model — `AI_MODEL` / `OLLAMA_CHAT_MODEL` (`qwen3:8b` locally) | `server/services/jdExtraction.ts`, `server/services/screening.ts` |
| Text embeddings: job ↔ CV semantic similarity shown on every screening, "similar candidates" for a job, semantic CV search | embedding model — `AI_EMBED_MODEL` / `OLLAMA_EMBED_MODEL` (`bge-m3`, 1024 dims) | `server/services/embeddings.ts`, `server/services/semantic.ts`, table `embeddings` (migration `0004`) |
| Lightweight classification: job-category suggestion for an uploaded JD that names none | light model — `AI_LIGHT_MODEL` / `OLLAMA_LIGHT_MODEL` (`qwen2.5:1.5b`) | `server/services/classify.ts` |

The `OLLAMA_*` names are accepted as aliases of the `AI_*` keys (`OLLAMA_BASE_URL`, `OLLAMA_CHAT_MODEL`, `OLLAMA_EMBED_MODEL`, `OLLAMA_LIGHT_MODEL`). Nothing in the browser ever talks to Ollama; every call is made by the Node API.

**Semantic score rubric.** `semanticScore = clamp((cosine − 0.35) / 0.45) × 100`: bge-m3 cosine similarity between the job text (title, skills, requirements, description) and the CV text (skills, experience, education, raw text without contact details), rescaled so its typical range for unrelated (≈0.35) to strongly related (≈0.80) professional documents maps onto 0–100. It is a monotonic rescaling for ranking and sourcing, shown next to the screening score and never blended into it; it is not a probability of hiring success and never decides anything.

## Running Ollama for a deployed backend
The hosted API cannot reach Ollama on your Mac. Options, in order of preference:
1. **Run Ollama on the server host** (`curl -fsSL https://ollama.com/install.sh | sh`, `ollama pull qwen3:8b bge-m3 qwen2.5:1.5b`); keep the default bind `127.0.0.1:11434` and set `OLLAMA_BASE_URL=http://127.0.0.1:11434`. Needs ≈ 8 GB RAM for the 8B model; a GPU makes extraction take seconds instead of minutes.
2. **A GPU box on a private network** (same VPC, WireGuard/Tailscale, or an SSH tunnel from the API host): bind Ollama to that interface (`OLLAMA_HOST=10.0.0.5:11434`) and point `OLLAMA_BASE_URL` at it. Never expose port 11434 to the internet — Ollama has no authentication.
3. **A hosted OpenAI-compatible provider** (Hugging Face router, Together, Groq, vLLM behind auth): `AI_BASE_URL=<server>/v1`, `AI_API_KEY`, `AI_MODEL`, `AI_EMBED_MODEL` (e.g. `BAAI/bge-m3`).
4. **Anthropic** for the chat tasks (`ANTHROPIC_API_KEY`); embeddings then need option 2 or 3 (`AI_EMBED_MODEL` is ignored on the Anthropic backend).
When no model is reachable the system keeps working: rule-based extraction and matching run, results are labelled, uploaded files stay stored and extraction can be re-run later.

## Choosing a backend
Set these in the server environment (`.env` locally, the platform's env in production), then restart the API. Admin → Integrations shows what is active.

| Backend | Variables | Notes |
|---|---|---|
| **Anthropic** | `ANTHROPIC_API_KEY`, optional `AI_MODEL` (default `claude-opus-5-5`) | Structured output via the SDK; best accuracy; paid per token. |
| **Ollama (local, free)** | `AI_BASE_URL=http://127.0.0.1:11434`, `AI_MODEL=<ollama model>` (e.g. `qwen3:8b`), optional `AI_CONTEXT_TOKENS` (default 16384) | Uses Ollama's native API with structured output and an explicit context window (the OpenAI-compatible endpoint would silently cut long CVs at 4096 tokens). Runs on your own machine/server; data never leaves it. RAM: 7B ≈ 8 GB, 1.5B ≈ 2 GB. |
| **Hugging Face Inference** | `AI_BASE_URL=https://router.huggingface.co/v1`, `AI_API_KEY=hf_…`, `AI_MODEL=<repo id>` | Hosted open models (e.g. `Qwen/Qwen2.5-7B-Instruct`, `meta-llama/Llama-3.1-8B-Instruct`). Pay-as-you-go / free tier. |
| **Any OpenAI-compatible server** (vLLM, LM Studio, Together, Groq, OpenRouter…) | `AI_BASE_URL=<server>/v1`, `AI_API_KEY`, `AI_MODEL` | Same code path as Ollama and Hugging Face. |

`AI_PROVIDER` is `auto` by default (Anthropic if its key is set; otherwise `AI_BASE_URL`, treated as Ollama when it points at port 11434 and as OpenAI-compatible otherwise). Force one with `AI_PROVIDER=anthropic|ollama|openai_compatible`; `AI_SCREENING=off` keeps the rule-based matcher only. Replies are streamed, and `AI_TIMEOUT_MS` (default 300000) bounds each call — a CPU-only machine with a 1.5B model needs a few minutes per CV, a GPU or a hosted model takes seconds.

### Ollama in 4 commands
```bash
brew install ollama            # or https://ollama.com/download (macOS / Linux / Windows)
ollama serve                   # starts the local server on :11434 (the desktop app does this automatically)
ollama pull qwen3:8b           # recommended; qwen2.5:7b also fine; qwen2.5:1.5b / llama3.2:3b only for demos
# .env
AI_BASE_URL=http://127.0.0.1:11434
AI_MODEL=qwen3:8b
AI_TIMEOUT_MS=900000           # CPU-only machines need minutes per document; GPUs take seconds
```
Qwen3, DeepSeek-R1, gpt-oss and similar "thinking" models are sent `think: false` so the reply is the JSON itself (the server detects them by name — see `thinkingModel` in `server/services/llm.ts`).
Then `pnpm dev` (or restart the production process). Apply to a job, or open an application and click **Re-screen**; the result shows "AI · qwen2.5:7b". On a server, run Ollama as a service on the same host (or set `AI_BASE_URL` to its private address) and keep port 11434 closed to the internet. Prompts for local models are trimmed to fit `AI_CONTEXT_TOKENS` (resume text first), so a very long CV is evaluated on its first ~35k characters at the default window.

### Hugging Face in 3 steps
1. Create a token at huggingface.co/settings/tokens with *Inference* permission.
2. Pick an instruct model that supports chat completion on the Inference Providers router (the model page shows "Inference Providers"). Example: `Qwen/Qwen2.5-7B-Instruct`.
3. `.env`: `AI_BASE_URL=https://router.huggingface.co/v1`, `AI_API_KEY=hf_xxx`, `AI_MODEL=Qwen/Qwen2.5-7B-Instruct`.
If the chosen provider rejects `response_format: json_schema`, the code automatically retries with `json_object` and the schema in the prompt, then validates the JSON.

### Picking a model
- The same backend serves two tasks: resume screening (CV + job → evidence-based score) and **JD extraction** (uploaded job description → structured draft, `server/services/jdExtraction.ts`). Both send the document as untrusted data and require schema-valid JSON.
- Verified on 1 Dec 2026: `qwen3:8b` on the same CPU-only laptop extracted the sample JD correctly (company, salary 25,000–35,000 INR monthly, 6 months experience, skills, education, benefits, highlight) in ≈ 163 s with no fields flagged for review. Resume evaluations take a similar time. Set `AI_TIMEOUT_MS` ≥ 600000 on CPU hardware; the admin UI shows the real stage while it runs.
- The task is reading a CV (up to ~40k characters) and returning ~2k tokens of JSON. Any instruct model with ≥ 8k context works; 7B+ parameters give noticeably better evidence quoting than 1–3B.
- Verified on 30 Nov 2026: `qwen2.5:1.5b` on a CPU-only laptop returns a valid evaluation in ≈ 20 s, but its evidence is thin and it can invent details (it cited a LinkedIn profile that was not in the CV). Treat anything below 7B as a demo; `qwen2.5:7b`, `llama3.1:8b` or a hosted model for real screening.
- Small models sometimes return scores > 100, loop, or skip fields; the server clamps scores, caps generation (`num_predict`/`max_tokens` 3500, repetition penalty for Ollama) and rejects incomplete JSON (you will see "AI evaluation (Ollama (local)) failed … Rule-based result shown instead" on the screening panel). Pick a larger model or Anthropic if that happens often.
- Cost / privacy: Ollama keeps CVs on your infrastructure; Anthropic and Hugging Face send the (redacted) CV text to the provider. Mention this in your privacy policy.

## Adding a backend that is not OpenAI-compatible
Implement one function in `server/services/screening.ts` with the signature `(config, provider, prompt) => Promise<LlmResult>` that returns the validated `evaluationSchema` object plus `model` and `usage`, add a `kind` to `AiProvider`/`resolveAiProvider`, and dispatch to it in `llmEvaluation`. Nothing else changes: the worker, storage, UI labels and tests all read from the same `LlmResult`.

## Testing a configuration
- `pnpm test` runs the provider unit tests with a fake server (`server/services/screening.providers.test.ts`).
- With a real backend configured, `pnpm test:e2e` applies with a sample CV and asserts a completed screening; check the provider name in Admin → AI Resume Screening.
- `pnpm db:purge-test` removes the suite's records afterwards (`--all` wipes every operational record, keeping admin accounts, settings and templates).
