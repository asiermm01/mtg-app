// Generado con scripts/pull-types.mjs. No editar a mano.
import { sqliteTable, AnySQLiteColumn, check, text, index, integer, primaryKey, real, foreignKey, numeric, blob } from "drizzle-orm/sqlite-core"
  import { sql } from "drizzle-orm"

export const migrations = sqliteTable("_migrations", {
	name: text().primaryKey(),
	appliedAt: text("applied_at").notNull(),
},
(table) => [
]);

export const cards = sqliteTable("cards", {
	id: text().primaryKey(),
	oracleId: text("oracle_id").notNull(),
	name: text().notNull(),
	printedName: text("printed_name"),
	lang: text().default("en").notNull(),
	setCode: text("set_code").notNull(),
	setName: text("set_name").notNull(),
	collectorNumber: text("collector_number").notNull(),
	rarity: text().notNull(),
	layout: text().notNull(),
	typeLine: text("type_line"),
	manaCost: text("mana_cost"),
	colorIdentity: text("color_identity").default("[]").notNull(),
	finishes: text().default("[]").notNull(),
	legalities: text().default("{}").notNull(),
	reserved: integer().default(0).notNull(),
	releasedAt: text("released_at"),
	imageUris: text("image_uris"),
	mtgjsonUuid: text("mtgjson_uuid"),
	cardmarketId: integer("cardmarket_id"),
	tcgplayerId: integer("tcgplayer_id"),
	updatedAt: text("updated_at").notNull(),
},
(table) => [
	index("idx_cards_cardmarket").on(table.cardmarketId),
	index("idx_cards_mtgjson").on(table.mtgjsonUuid),
	index("idx_cards_set_number").on(table.setCode, table.collectorNumber),
	index("idx_cards_name").on(table.name),
	index("idx_cards_oracle").on(table.oracleId),
]);

export const priceSources = sqliteTable("price_sources", {
	id: text().primaryKey(),
	name: text().notNull(),
	currency: text().notNull(),
	kind: text().notNull(),
	weight: integer().default(0).notNull(),
	termsUrl: text("terms_url"),
	termsNotes: text("terms_notes"),
},
(table) => [
]);

export const fxRates = sqliteTable("fx_rates", {
	date: text().notNull(),
	base: text().notNull(),
	quote: text().notNull(),
	rate: real().notNull(),
},
(table) => [
	primaryKey({ columns: [table.date, table.base, table.quote], name: "fx_rates_date_base_quote_pk"})
]);

export const collectionItems = sqliteTable("collection_items", {
	id: integer().primaryKey(),
	cardId: text("card_id").notNull().references(() => cards.id),
	quantity: integer().notNull(),
	finish: text().notNull(),
	condition: text().default("NM").notNull(),
	language: text().default("en").notNull(),
	purchasePriceCents: integer("purchase_price_cents"),
	purchaseCurrency: text("purchase_currency"),
	purchaseDate: text("purchase_date"),
	source: text().default("manual").notNull(),
	importBatchId: integer("import_batch_id").references(() => importBatches.id),
	notes: text(),
	createdAt: text("created_at").notNull(),
	updatedAt: text("updated_at").notNull(),
},
(table) => [
	index("idx_collection_card").on(table.cardId),
]);

export const importBatches = sqliteTable("import_batches", {
	id: integer().primaryKey(),
	filename: text().notNull(),
	format: text().notNull(),
	mode: text().notNull(),
	status: text().notNull(),
	columnMap: text("column_map"),
	createdAt: text("created_at").notNull(),
	committedAt: text("committed_at"),
},
(table) => [
]);

export const importRows = sqliteTable("import_rows", {
	id: integer().primaryKey(),
	batchId: integer("batch_id").notNull().references(() => importBatches.id),
	rowNumber: integer("row_number").notNull(),
	raw: text().notNull(),
	status: text().notNull(),
	cardId: text("card_id").references(() => cards.id),
	candidates: text(),
	message: text(),
},
(table) => [
	index("idx_import_rows_batch").on(table.batchId),
]);

export const priceChecks = sqliteTable("price_checks", {
	id: integer().primaryKey(),
	createdAt: text("created_at").notNull(),
	scope: text().notNull(),
	dataDate: text("data_date").notNull(),
	sources: text().notNull(),
	totalCardmarketCents: integer("total_cardmarket_cents").notNull(),
	totalPlatformAvgCents: integer("total_platform_avg_cents").notNull(),
	unpricedCount: integer("unpriced_count").default(0).notNull(),
	note: text(),
},
(table) => [
]);

export const priceCheckItems = sqliteTable("price_check_items", {
	checkId: integer("check_id").notNull().references(() => priceChecks.id),
	cardId: text("card_id").notNull().references(() => cards.id),
	finish: text().notNull(),
	inCollectionQty: integer("in_collection_qty").default(0).notNull(),
	isFavorite: integer("is_favorite").default(0).notNull(),
	isProxy: integer("is_proxy").default(0).notNull(),
	cardmarketCents: integer("cardmarket_cents"),
	platformAvgCents: integer("platform_avg_cents"),
	perSource: text("per_source").notNull(),
},
(table) => [
	primaryKey({ columns: [table.checkId, table.cardId, table.finish], name: "price_check_items_check_id_card_id_finish_pk"})
]);

export const favorites = sqliteTable("favorites", {
	cardId: text("card_id").notNull().references(() => cards.id),
	finish: text().default("nonfoil").notNull(),
	addedAt: text("added_at").notNull(),
	priceAtAddCents: integer("price_at_add_cents"),
	note: text(),
},
(table) => [
	primaryKey({ columns: [table.cardId, table.finish], name: "favorites_card_id_finish_pk"})
]);

export const proxyWishlist = sqliteTable("proxy_wishlist", {
	id: integer().primaryKey(),
	oracleId: text("oracle_id").notNull(),
	preferredCardId: text("preferred_card_id").references(() => cards.id),
	deckName: text("deck_name"),
	priority: integer().default(2).notNull(),
	targetPriceCents: integer("target_price_cents"),
	addedAt: text("added_at").notNull(),
	purchasedAt: text("purchased_at"),
	collectionItemId: integer("collection_item_id").references(() => collectionItems.id),
},
(table) => [
]);

export const alerts = sqliteTable("alerts", {
	id: integer().primaryKey(),
	targetType: text("target_type").notNull(),
	targetRef: text("target_ref").notNull(),
	kind: text().notNull(),
	threshold: integer().notNull(),
	active: integer().default(1).notNull(),
	lastTriggeredAt: text("last_triggered_at"),
},
(table) => [
]);

export const explanations = sqliteTable("explanations", {
	id: integer().primaryKey(),
	cardId: text("card_id").notNull().references(() => cards.id),
	finish: text().notNull(),
	windowDays: integer("window_days").notNull(),
	changePctBp: integer("change_pct_bp").notNull(),
	createdAt: text("created_at").notNull(),
	hypotheses: text().notNull(),
	toolsUsed: text("tools_used").notNull(),
	aiUsageId: integer("ai_usage_id").references(() => aiUsage.id),
},
(table) => [
]);

export const usageSeries = sqliteTable("usage_series", {
	oracleId: text("oracle_id").notNull(),
	source: text().notNull(),
	format: text().notNull(),
	date: text().notNull(),
	metric: text().notNull(),
	value: real().notNull(),
},
(table) => [
	primaryKey({ columns: [table.oracleId, table.source, table.format, table.date, table.metric], name: "usage_series_oracle_id_source_format_date_metric_pk"})
]);

export const archetypeSeries = sqliteTable("archetype_series", {
	archetype: text().notNull(),
	source: text().notNull(),
	format: text().notNull(),
	date: text().notNull(),
	share: real().notNull(),
},
(table) => [
	primaryKey({ columns: [table.archetype, table.source, table.format, table.date], name: "archetype_series_archetype_source_format_date_pk"})
]);

export const summaries = sqliteTable("summaries", {
	id: integer().primaryKey(),
	period: text().notNull(),
	periodStart: text("period_start").notNull(),
	periodEnd: text("period_end").notNull(),
	createdAt: text("created_at").notNull(),
	data: text().notNull(),
	narrative: text(),
	aiUsageId: integer("ai_usage_id").references(() => aiUsage.id),
},
(table) => [
]);

export const scenarios = sqliteTable("scenarios", {
	id: integer().primaryKey(),
	createdAt: text("created_at").notNull(),
	inputText: text("input_text").notNull(),
	interpretation: text().notNull(),
	results: text().notNull(),
	aiUsageId: integer("ai_usage_id").references(() => aiUsage.id),
},
(table) => [
]);

export const modelRuns = sqliteTable("model_runs", {
	id: integer().primaryKey(),
	createdAt: text("created_at").notNull(),
	modelVersion: text("model_version").notNull(),
	kind: text().notNull(),
	params: text().notNull(),
	metrics: text(),
},
(table) => [
]);

export const predictions = sqliteTable("predictions", {
	id: integer().primaryKey(),
	createdAt: text("created_at").notNull(),
	origin: text().notNull(),
	originRef: integer("origin_ref"),
	cardId: text("card_id").notNull().references(() => cards.id),
	finish: text().notNull(),
	horizonWeeks: integer("horizon_weeks").notNull(),
	direction: text().notNull(),
	thresholdPctBp: integer("threshold_pct_bp").notNull(),
	probability: real(),
	reliability: text().notNull(),
	rationale: text().notNull(),
	priceAtCreationCents: integer("price_at_creation_cents").notNull(),
	dueAt: text("due_at").notNull(),
	resolvedAt: text("resolved_at"),
	outcomePriceCents: integer("outcome_price_cents"),
	hit: integer(),
},
(table) => [
	index("idx_predictions_due").on(table.dueAt, table.resolvedAt),
]);

export const platforms = sqliteTable("platforms", {
	id: text().primaryKey(),
	name: text().notNull(),
	currency: text().notNull(),
	commissionBp: integer("commission_bp").default(0).notNull(),
	fixedFeeCents: integer("fixed_fee_cents").default(0).notNull(),
	paymentFeeBp: integer("payment_fee_bp").default(0).notNull(),
	paymentFixedCents: integer("payment_fixed_cents").default(0).notNull(),
	shippingCents: integer("shipping_cents").default(0).notNull(),
	usableFromSpain: integer("usable_from_spain").default(1).notNull(),
	notes: text(),
	sourceUrl: text("source_url"),
	verifiedAt: text("verified_at"),
},
(table) => [
]);

export const tradeLists = sqliteTable("trade_lists", {
	id: integer().primaryKey(),
	name: text().notNull(),
	createdAt: text("created_at").notNull(),
},
(table) => [
]);

export const tradeListItems = sqliteTable("trade_list_items", {
	listId: integer("list_id").notNull().references(() => tradeLists.id),
	cardId: text("card_id").notNull().references(() => cards.id),
	finish: text().notNull(),
	condition: text().default("NM").notNull(),
	quantity: integer().default(1).notNull(),
},
(table) => [
	primaryKey({ columns: [table.listId, table.cardId, table.finish, table.condition], name: "trade_list_items_list_id_card_id_finish_condition_pk"})
]);

export const simulatedTrades = sqliteTable("simulated_trades", {
	id: integer().primaryKey(),
	createdAt: text("created_at").notNull(),
	side: text().notNull(),
	cardId: text("card_id").notNull().references(() => cards.id),
	finish: text().notNull(),
	condition: text().notNull(),
	language: text().default("en").notNull(),
	quantity: integer().notNull(),
	priceCents: integer("price_cents").notNull(),
	currency: text().default("EUR").notNull(),
	platformId: text("platform_id").notNull().references(() => platforms.id),
	strategy: text(),
	reason: text().notNull(),
	controlCardId: text("control_card_id").references(() => cards.id),
	controlPriceCents: integer("control_price_cents"),
},
(table) => [
]);

export const tradeNotes = sqliteTable("trade_notes", {
	id: integer().primaryKey(),
	tradeId: integer("trade_id").notNull().references(() => simulatedTrades.id),
	createdAt: text("created_at").notNull(),
	text: text().notNull(),
},
(table) => [
]);

export const tradeEvaluations = sqliteTable("trade_evaluations", {
	tradeId: integer("trade_id").notNull().references(() => simulatedTrades.id),
	horizonWeeks: integer("horizon_weeks").notNull(),
	evaluatedAt: text("evaluated_at").notNull(),
	marketPriceCents: integer("market_price_cents").notNull(),
	netResultCents: integer("net_result_cents").notNull(),
	controlNetResultCents: integer("control_net_result_cents"),
},
(table) => [
	primaryKey({ columns: [table.tradeId, table.horizonWeeks], name: "trade_evaluations_trade_id_horizon_weeks_pk"})
]);

export const chatThreads = sqliteTable("chat_threads", {
	id: integer().primaryKey(),
	title: text(),
	createdAt: text("created_at").notNull(),
},
(table) => [
]);

export const chatMessages = sqliteTable("chat_messages", {
	id: integer().primaryKey(),
	threadId: integer("thread_id").notNull().references(() => chatThreads.id),
	role: text().notNull(),
	content: text().notNull(),
	toolsUsed: text("tools_used"),
	createdAt: text("created_at").notNull(),
	aiUsageId: integer("ai_usage_id").references(() => aiUsage.id),
},
(table) => [
]);

export const aiUsage = sqliteTable("ai_usage", {
	id: integer().primaryKey(),
	createdAt: text("created_at").notNull(),
	feature: text().notNull(),
	model: text().notNull(),
	inputTokens: integer("input_tokens").notNull(),
	outputTokens: integer("output_tokens").notNull(),
	costMicroUsd: integer("cost_micro_usd").notNull(),
},
(table) => [
]);

export const settings = sqliteTable("settings", {
	key: text().primaryKey(),
	value: text().notNull(),
},
(table) => [
]);

export const jobRuns = sqliteTable("job_runs", {
	id: integer().primaryKey(),
	job: text().notNull(),
	startedAt: text("started_at").notNull(),
	finishedAt: text("finished_at"),
	status: text().notNull(),
	detail: text(),
},
(table) => [
	index("idx_job_runs_job").on(table.job, table.startedAt),
]);

export const cardNames = sqliteTable("card_names", {
	oracleId: text("oracle_id").primaryKey(),
	name: text().notNull(),
	normName: text("norm_name").notNull(),
	kind: text().notNull(),
},
(table) => [
]);

export const cardNamesFts = sqliteTable("card_names_fts", {
	normName: numeric("norm_name"),
	cardNamesFts: numeric("card_names_fts"),
	rank: numeric(),
},
(table) => [
]);

export const cardNamesFtsData = sqliteTable("card_names_fts_data", {
	id: integer().primaryKey(),
	block: blob(),
},
(table) => [
]);

export const cardNamesFtsIdx = sqliteTable("card_names_fts_idx", {
	segid: numeric().notNull(),
	term: numeric().notNull(),
	pgno: numeric(),
},
(table) => [
	primaryKey({ columns: [table.segid, table.term], name: "card_names_fts_idx_segid_term_pk"})
]);

export const cardNamesFtsDocsize = sqliteTable("card_names_fts_docsize", {
	id: integer().primaryKey(),
	sz: blob(),
},
(table) => [
]);

export const cardNamesFtsConfig = sqliteTable("card_names_fts_config", {
	k: numeric().primaryKey().notNull(),
	v: numeric(),
},
(table) => [
]);

export const syncState = sqliteTable("sync_state", {
	source: text().primaryKey(),
	remoteUpdatedAt: text("remote_updated_at"),
	localFile: text("local_file"),
	importedAt: text("imported_at"),
	detail: text(),
},
(table) => [
]);

export const cardKeys = sqliteTable("card_keys", {
	key: integer().primaryKey(),
	cardId: text("card_id").notNull().references(() => cards.id),
},
(table) => [
]);

export const mtgjsonMap = sqliteTable("mtgjson_map", {
	uuid: text().primaryKey(),
	cardId: text("card_id").notNull().references(() => cards.id),
},
(table) => [
	index("idx_mtgjson_map_card").on(table.cardId),
]);

export const priceLatest = sqliteTable("price_latest", {
	cardId: text("card_id").notNull().references(() => cards.id),
	finish: text().notNull(),
	sourceId: text("source_id").notNull().references(() => priceSources.id),
	priceType: text("price_type").notNull(),
	date: text().notNull(),
	amountCents: integer("amount_cents").notNull(),
	currency: text().notNull(),
},
(table) => [
	primaryKey({ columns: [table.cardId, table.finish, table.sourceId, table.priceType], name: "price_latest_card_id_finish_source_id_price_type_pk"})
]);

export const priceHistory = sqliteTable("price_history", {
	cardKey: integer("card_key").notNull().references(() => cardKeys.key),
	finish: integer().notNull(),
	day: integer().notNull(),
	cardmarketCents: integer("cardmarket_cents"),
	platformAvgCents: integer("platform_avg_cents"),
},
(table) => [
	index("idx_price_history_day").on(table.day),
	primaryKey({ columns: [table.cardKey, table.finish, table.day], name: "price_history_card_key_finish_day_pk"})
]);

