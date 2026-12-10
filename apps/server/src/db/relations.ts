import { relations } from "drizzle-orm/relations";
import { priceSources, priceDaily, cards, importBatches, collectionItems, importRows, priceCheckItems, priceChecks, favorites, proxyWishlist, aiUsage, explanations, summaries, scenarios, predictions, tradeListItems, tradeLists, simulatedTrades, platforms, tradeNotes, tradeEvaluations, chatMessages, chatThreads } from "./schema.js";

export const priceDailyRelations = relations(priceDaily, ({one}) => ({
	priceSource: one(priceSources, {
		fields: [priceDaily.sourceId],
		references: [priceSources.id]
	}),
	card: one(cards, {
		fields: [priceDaily.cardId],
		references: [cards.id]
	}),
}));

export const priceSourcesRelations = relations(priceSources, ({many}) => ({
	priceDailies: many(priceDaily),
}));

export const cardsRelations = relations(cards, ({many}) => ({
	priceDailies: many(priceDaily),
	collectionItems: many(collectionItems),
	importRows: many(importRows),
	priceCheckItems: many(priceCheckItems),
	favorites: many(favorites),
	proxyWishlists: many(proxyWishlist),
	explanations: many(explanations),
	predictions: many(predictions),
	tradeListItems: many(tradeListItems),
	simulatedTrades_controlCardId: many(simulatedTrades, {
		relationName: "simulatedTrades_controlCardId_cards_id"
	}),
	simulatedTrades_cardId: many(simulatedTrades, {
		relationName: "simulatedTrades_cardId_cards_id"
	}),
}));

export const collectionItemsRelations = relations(collectionItems, ({one, many}) => ({
	importBatch: one(importBatches, {
		fields: [collectionItems.importBatchId],
		references: [importBatches.id]
	}),
	card: one(cards, {
		fields: [collectionItems.cardId],
		references: [cards.id]
	}),
	proxyWishlists: many(proxyWishlist),
}));

export const importBatchesRelations = relations(importBatches, ({many}) => ({
	collectionItems: many(collectionItems),
	importRows: many(importRows),
}));

export const importRowsRelations = relations(importRows, ({one}) => ({
	card: one(cards, {
		fields: [importRows.cardId],
		references: [cards.id]
	}),
	importBatch: one(importBatches, {
		fields: [importRows.batchId],
		references: [importBatches.id]
	}),
}));

export const priceCheckItemsRelations = relations(priceCheckItems, ({one}) => ({
	card: one(cards, {
		fields: [priceCheckItems.cardId],
		references: [cards.id]
	}),
	priceCheck: one(priceChecks, {
		fields: [priceCheckItems.checkId],
		references: [priceChecks.id]
	}),
}));

export const priceChecksRelations = relations(priceChecks, ({many}) => ({
	priceCheckItems: many(priceCheckItems),
}));

export const favoritesRelations = relations(favorites, ({one}) => ({
	card: one(cards, {
		fields: [favorites.cardId],
		references: [cards.id]
	}),
}));

export const proxyWishlistRelations = relations(proxyWishlist, ({one}) => ({
	collectionItem: one(collectionItems, {
		fields: [proxyWishlist.collectionItemId],
		references: [collectionItems.id]
	}),
	card: one(cards, {
		fields: [proxyWishlist.preferredCardId],
		references: [cards.id]
	}),
}));

export const explanationsRelations = relations(explanations, ({one}) => ({
	aiUsage: one(aiUsage, {
		fields: [explanations.aiUsageId],
		references: [aiUsage.id]
	}),
	card: one(cards, {
		fields: [explanations.cardId],
		references: [cards.id]
	}),
}));

export const aiUsageRelations = relations(aiUsage, ({many}) => ({
	explanations: many(explanations),
	summaries: many(summaries),
	scenarios: many(scenarios),
	chatMessages: many(chatMessages),
}));

export const summariesRelations = relations(summaries, ({one}) => ({
	aiUsage: one(aiUsage, {
		fields: [summaries.aiUsageId],
		references: [aiUsage.id]
	}),
}));

export const scenariosRelations = relations(scenarios, ({one}) => ({
	aiUsage: one(aiUsage, {
		fields: [scenarios.aiUsageId],
		references: [aiUsage.id]
	}),
}));

export const predictionsRelations = relations(predictions, ({one}) => ({
	card: one(cards, {
		fields: [predictions.cardId],
		references: [cards.id]
	}),
}));

export const tradeListItemsRelations = relations(tradeListItems, ({one}) => ({
	card: one(cards, {
		fields: [tradeListItems.cardId],
		references: [cards.id]
	}),
	tradeList: one(tradeLists, {
		fields: [tradeListItems.listId],
		references: [tradeLists.id]
	}),
}));

export const tradeListsRelations = relations(tradeLists, ({many}) => ({
	tradeListItems: many(tradeListItems),
}));

export const simulatedTradesRelations = relations(simulatedTrades, ({one, many}) => ({
	card_controlCardId: one(cards, {
		fields: [simulatedTrades.controlCardId],
		references: [cards.id],
		relationName: "simulatedTrades_controlCardId_cards_id"
	}),
	platform: one(platforms, {
		fields: [simulatedTrades.platformId],
		references: [platforms.id]
	}),
	card_cardId: one(cards, {
		fields: [simulatedTrades.cardId],
		references: [cards.id],
		relationName: "simulatedTrades_cardId_cards_id"
	}),
	tradeNotes: many(tradeNotes),
	tradeEvaluations: many(tradeEvaluations),
}));

export const platformsRelations = relations(platforms, ({many}) => ({
	simulatedTrades: many(simulatedTrades),
}));

export const tradeNotesRelations = relations(tradeNotes, ({one}) => ({
	simulatedTrade: one(simulatedTrades, {
		fields: [tradeNotes.tradeId],
		references: [simulatedTrades.id]
	}),
}));

export const tradeEvaluationsRelations = relations(tradeEvaluations, ({one}) => ({
	simulatedTrade: one(simulatedTrades, {
		fields: [tradeEvaluations.tradeId],
		references: [simulatedTrades.id]
	}),
}));

export const chatMessagesRelations = relations(chatMessages, ({one}) => ({
	aiUsage: one(aiUsage, {
		fields: [chatMessages.aiUsageId],
		references: [aiUsage.id]
	}),
	chatThread: one(chatThreads, {
		fields: [chatMessages.threadId],
		references: [chatThreads.id]
	}),
}));

export const chatThreadsRelations = relations(chatThreads, ({many}) => ({
	chatMessages: many(chatMessages),
}));