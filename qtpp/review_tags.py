"""Optional, offline embedding-based ontology suggestions for Review."""

from __future__ import annotations

import threading
from typing import Any, Sequence

ERAS: dict[str, str] = {
    "Ancient": "prehistory and antiquity: early civilizations, ancient Greece, the Roman Republic and Empire, Persian, Hellenistic, Han and Maurya empires, ancient Egypt and Mesopotamia",
    "Medieval": "late antiquity and the Middle Ages: fall of Rome, Byzantine Empire, rise of Islam, Carolingians, Vikings, crusades, feudalism, Mongol conquests, Black Death, Tang and Song China",
    "Early modern": "1500 to 1789: Renaissance, Reformation, voyages of discovery, Spanish and Ottoman empires, absolutist monarchs, Thirty Years War, scientific revolution, colonial settlement, Mughal and Qing empires, Enlightenment",
    "Revolutionary and industrial age": "1789 to 1870: American, French, Haitian and Latin American revolutions, Napoleon, Industrial Revolution, Victorian era, revolutions of 1848, nationalism and unification, westward expansion, American Civil War",
    "Imperial age and World War I": "1870 to 1920: new imperialism and the scramble for Africa, Meiji Japan, Gilded Age, Belle Epoque, Opium Wars, World War I, Russian Revolution",
    "Interwar and World War II": "1920 to 1945: Roaring Twenties, Great Depression, rise of fascism, Weimar Germany, Stalin, World War II, the Holocaust",
    "Postwar to present": "1945 to today: Cold War, decolonization, Korean and Vietnam wars, civil rights movement, fall of the Soviet Union, globalization, twenty-first century",
}

REGIONS: dict[str, str] = {
    "United States": "United States history, American presidents, Congress, American colonies, Civil War, American West and Native American nations",
    "Canada": "Canada, Canadian provinces, Quebec, the Hudson's Bay Company",
    "Latin America": "Mexico, Central America, Aztec and Maya civilizations, Mexican Revolution, the Caribbean, Cuba, Haiti, Jamaica, plantation slavery, West Indies, Brazil, Portuguese colonial rule, Amazon, Peru, Inca Empire, Chile, Argentina, Colombia, Venezuela, Bolivar, Spanish colonial South America",
    "British Isles": "Britain, England, Scotland, Wales, Ireland, the British monarchy, Parliament, British Empire, London, the Irish famine, Irish independence",
    "France": "France, French kings, the French Revolution, Napoleon, Paris, French colonial empire",
    "Germany and Central Europe": "Germany, Prussia, Austria and the Habsburg monarchy, Holy Roman Empire, Switzerland, Nazi Germany",
    "Italy": "Italy, Italian city-states, papacy, Venice, Florence, Italian unification",
    "Iberia": "Spain, Portugal, the Spanish Empire, Reconquista, Spanish Civil War",
    "Low Countries and Scandinavia": "Netherlands, Belgium, Denmark, Norway, Sweden, Finland, the Dutch Republic, Vikings",
    "Russia and the Soviet Union": "Russia, Russian tsars, Soviet Union, Moscow, Ukraine and Belarus",
    "Eastern Europe and the Balkans": "Poland, Hungary, Czech lands, Romania, Serbia, Yugoslavia, Balkan states",
    "Ancient/Classical Mediterranean": "ancient and classical Greece and Rome: Athens, Sparta, Macedonia, the Aegean, Roman Republic and Empire, Roman emperors and generals, Latin authors, the Mediterranean provinces, Carthage and the Punic Wars",
    "Egypt and North Africa": "ancient and modern Egypt, pharaohs, the Nile, Cairo, Ptolemies, Morocco, Algeria, Tunisia, Libya, the Maghreb",
    "Sub-Saharan Africa": "West, East and Southern Africa: Ghana, Mali, Songhai, Nigeria, Benin, the Sahel, Ethiopia, Kenya, Tanzania, Zulu kingdom, South Africa, Zimbabwe, Congo",
    "Southwest Asia": "Israel, Palestine, Jerusalem, Syria, Lebanon, Jordan, Arabian peninsula, Saudi Arabia, Islamic caliphates, Mesopotamia, Babylon, Assyria, Sumer, Persia, Iran, Achaemenid and Sasanian empires, Ottoman Empire, Turkey, Anatolia, Constantinople and Istanbul, Seljuk Turks",
    "India and South Asia": "India, Mughal Empire, British Raj, Pakistan, Bangladesh, Sri Lanka, Nepal",
    "China": "China, Chinese dynasties, emperors, Communist China, Beijing, Taiwan, Tibet",
    "Japan": "Japan, shoguns, samurai, Meiji restoration, Tokyo, imperial Japan",
    "Korea": "Korea, Korean kingdoms, Joseon dynasty, North and South Korea",
    "Southeast Asia": "Vietnam, Thailand, Cambodia, Burma, Indonesia, Philippines, Malaysia, Singapore",
    "Central Asia and the Steppe": "Central Asia, Mongol Empire, Genghis Khan, Silk Road, Timur, Kazakhstan, Uzbekistan, Afghanistan",
    "Australia and the Pacific": "Australia, New Zealand, Polynesia, Hawaii, Pacific islands, Aboriginal peoples, Maori",
}

MODEL_NAME = "sentence-transformers/all-MiniLM-L6-v2"
ERA_TEMPERATURE = 0.03
REGION_TEMPERATURE = 0.02
THRESHOLD = 0.25
LIMIT = 3
CATEGORIES = frozenset({"history", "literature", "fine arts"})
_MODEL_LOCK = threading.RLock()


def vocabulary() -> dict[str, list[str]]:
    return {"eras": list(ERAS), "regions": list(REGIONS)}


class ReviewTagger:
    """Load and use the local encoder under a process-wide lock."""

    def __init__(self) -> None:
        self._encoder: Any = None
        self._matrices: tuple[Any, Any] | None = None

    def suggest(self, texts: Sequence[str]) -> list[dict[str, list[dict[str, Any]]]]:
        with _MODEL_LOCK:
            import numpy as np
            from sentence_transformers import SentenceTransformer

            if self._encoder is None:
                self._encoder = SentenceTransformer(MODEL_NAME, local_files_only=True)
            if self._matrices is None:
                descriptions = [
                    f"{tag}: {description}"
                    for vocab in (ERAS, REGIONS)
                    for tag, description in vocab.items()
                ]
                matrix = self._encode(descriptions)
                self._matrices = (matrix[:len(ERAS)], matrix[len(ERAS):])
            if not texts:
                return []
            vectors = self._encode(list(texts))
            results: list[dict[str, list[dict[str, Any]]]] = [
                {"eras": [], "regions": []} for _ in texts
            ]
            for name, vocab, matrix, temperature in (
                ("eras", ERAS, self._matrices[0], ERA_TEMPERATURE),
                ("regions", REGIONS, self._matrices[1], REGION_TEMPERATURE),
            ):
                scaled = (vectors @ matrix.T) / temperature
                scaled -= scaled.max(axis=1, keepdims=True)
                weights = np.exp(scaled)
                confidences = weights / weights.sum(axis=1, keepdims=True)
                if not np.isfinite(confidences).all():
                    raise ValueError("encoder returned non-finite similarities")
                tags = list(vocab)
                for result, row in zip(results, confidences):
                    order = np.argsort(-row)[:LIMIT]
                    result[name] = [
                        {"tag": tags[i], "score": float(row[i])}
                        for i in order if row[i] >= THRESHOLD
                    ]
            return results

    def _encode(self, texts: list[str]) -> Any:
        return self._encoder.encode(
            texts, batch_size=64, normalize_embeddings=True, show_progress_bar=False
        )
