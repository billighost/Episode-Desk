import React, { useState } from "react";
import type { ReleaseItem, SearchAnimeItem } from "../../types/anime";
import { formatRelativeTime } from "../../utils/episodes";

interface ReleaseCardProps {
  item: ReleaseItem;
  savedCount: number;
  onSelect: (session: string) => void;
}

export const ReleaseCard: React.FC<ReleaseCardProps> = ({
  item,
  savedCount,
  onSelect,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const relativeTime = formatRelativeTime(item.createdAt);

  return (
    <button
      type="button"
      className="firn-anime-card"
      onClick={() => onSelect(item.animeSession)}
    >
      <div className="card-media">
        {item.snapshot && !imgFailed ? (
          <img
            src={item.snapshot}
            alt={item.animeTitle}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <div className="card-fallback-art">{item.animeTitle}</div>
        )}
        {savedCount > 0 && (
          <span className="saved-count-stamp">{savedCount} saved</span>
        )}
        {item.audio === "dub" && <span className="dub-stamp">DUB</span>}
        <span className="ep-stamp">EP {item.episode}</span>
      </div>
      <div className="card-caption">
        <span className="card-title">{item.animeTitle}</span>
        <div className="card-submeta">
          <span>{item.fansub || (item.audio === "dub" ? "English" : "Sub")}</span>
          {relativeTime && <span>{relativeTime}</span>}
        </div>
      </div>
    </button>
  );
};

interface SearchPosterCardProps {
  item: SearchAnimeItem;
  savedCount: number;
  onSelect: (session: string) => void;
}

export const SearchPosterCard: React.FC<SearchPosterCardProps> = ({
  item,
  savedCount,
  onSelect,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <button
      type="button"
      className="firn-anime-card"
      onClick={() => onSelect(item.session)}
    >
      <div className="card-media poster-aspect">
        {item.poster && !imgFailed ? (
          <img
            src={item.poster}
            alt={item.title}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <div className="card-fallback-art">{item.title}</div>
        )}
        {savedCount > 0 && (
          <span className="saved-count-stamp">{savedCount} saved</span>
        )}
        {item.type && (
          <span className="dub-stamp">
            {item.type}
            {item.year ? ` · ${item.year}` : ""}
          </span>
        )}
        {item.episodes != null && (
          <span className="ep-stamp">
            {item.episodes} {item.episodes === 1 ? "ep" : "eps"}
          </span>
        )}
      </div>
      <div className="card-caption">
        <span className="card-title">{item.title}</span>
        <div className="card-submeta">
          <span>{item.season && item.year ? `${item.season} ${item.year}` : item.year || item.type || ""}</span>
          <span>{item.status === "Currently Airing" ? "Airing" : ""}</span>
        </div>
      </div>
    </button>
  );
};
