import * as fs from "fs";

const REGION = (process.env.REGION || "GLOBAL").toUpperCase();
const SELECTED_CATEGORY = (process.env.CATEGORY || "ALL").trim();
const CUSTOM_TOPICS = (process.env.CUSTOM_TOPICS || "").trim();
const API_KEY = process.env.GEMINI_API;

interface CategoryEntry {
  id?: string;
  topics: string[];
}

function loadCategories(): Record<string, CategoryEntry> {
  if (CUSTOM_TOPICS) {
    return {
      "Custom Search": {
        topics: CUSTOM_TOPICS.split(",").map((t) => t.trim()).filter(Boolean),
      },
    };
  }

  const all: Record<string, CategoryEntry> = JSON.parse(fs.readFileSync("niches.json", "utf8"));
  if (SELECTED_CATEGORY && SELECTED_CATEGORY !== "ALL" && all[SELECTED_CATEGORY]) {
    return { [SELECTED_CATEGORY]: all[SELECTED_CATEGORY] };
  }
  return all;
}

async function fetchSuggestions(query: string): Promise<string[]> {
  const regionParam = REGION !== "GLOBAL" ? "&gl=" + REGION : "";
  const url = "https://suggestqueries.google.com/complete/search?client=firefox&ds=yt" + regionParam + "&q=" + encodeURIComponent(query);
  const res = await fetch(url);
  const data = await res.json();
  return data[1] || [];
}

async function findOutliers(keyword: string, categoryId?: string) {
  if (!API_KEY) {
    console.log("No GEMINI_API key found—skipping outlier check.");
    return [];
  }

  const base = "https://www.googleapis.com/youtube/v3";
  const regionParam = REGION !== "GLOBAL" ? "&regionCode=" + REGION : "";
  const catParam = categoryId ? "&videoCategoryId=" + categoryId : "";
  const searchUrl = base + "/search?part=snippet&type=video&maxResults=15" + regionParam + catParam + "&q=" + encodeURIComponent(keyword) + "&key=" + API_KEY;
  const searchRes = await fetch(searchUrl).then((r) => r.json());
  if (!searchRes.items) return [];

  const videoIds = searchRes.items.map((item: any) => item.id.videoId).join(",");
  const channelIds = [...new Set(searchRes.items.map((item: any) => item.snippet.channelId))].join(",");

  const [videosData, channelsData] = await Promise.all([
    fetch(base + "/videos?part=snippet,statistics&id=" + videoIds + "&key=" + API_KEY).then((r) => r.json()),
    fetch(base + "/channels?part=statistics&id=" + channelIds + "&key=" + API_KEY).then((r) => r.json()),
  ]);

  const subMap: Record<string, number> = {};
  for (const ch of channelsData.items || []) {
    subMap[ch.id] = Number(ch.statistics.subscriberCount) || 1;
  }

  const outliers = [];
  for (const vid of videosData.items || []) {
    const views = Number(vid.statistics.viewCount) || 0;
    const subs = subMap[vid.snippet.channelId] || 1;
    const score = Number((views / subs).toFixed(1));

    if (score >= 3.0 && views >= 10000) {
      outliers.push({
        title: vid.snippet.title,
        url: "https://www.youtube.com/watch?v=" + vid.id,
        views,
        subscribers: subs,
        outlierScore: score + "x",
      });
    }
  }

  return outliers.sort((a, b) => parseFloat(b.outlierScore) - parseFloat(a.outlierScore));
}

async function run() {
  const categories = loadCategories();
  const output: Record<string, any> = {
    region: REGION,
    selectedCategory: SELECTED_CATEGORY,
    updatedAt: new Date().toISOString(),
    categories: {},
  };

  for (const [catName, config] of Object.entries(categories)) {
    output.categories[catName] = {};
    for (const topic of config.topics) {
      console.log("[" + REGION + " | " + catName + "] Checking " + topic + "...");
      const suggestions = await fetchSuggestions(topic);
      const topQuery = suggestions[0] || topic;
      const outliers = await findOutliers(topQuery, config.id);

      output.categories[catName][topic] = {
        searchSuggestions: suggestions,
        topQueryChecked: topQuery,
        outlierVideos: outliers,
      };
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  fs.mkdirSync("data", { recursive: true });
  fs.writeFileSync("data/results.json", JSON.stringify(output, null, 2));
  console.log("Done! Saved results to data/results.json");
}

run();
