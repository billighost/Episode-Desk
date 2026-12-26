import React from "react";
import type { ReleaseItem, SearchAnimeItem } from "../../types/anime";
import { formatRelativeTime } from "../../utils/episodes";
import { SafeImage } from "../ui/SafeImage";

interface ReleaseCardProps {
  item: ReleaseItem;
  savedCount: number;
  onSelect: (session: string) => void;
}

const ReleaseCardInner: React.FC<ReleaseCardProps> = ({
  item,
  savedCount,
  onSelect,
}) => {
  const relativeTime = formatRelativeTime(item.createdAt);

  return (
    <button
      type="button"
      className="firn-anime-card"
      data-crack-surface="plaque"
      data-refract-lens="card"
      data-refract-only="glass"
      onClick={() => onSelect(item.animeSession)}
    >
      <div className="card-media">
        <SafeImage
          src={item.snapshot}
          alt=""
          fallback={<div className="card-fallback-art">{item.animeTitle}</div>}
        />
        {savedCount > 0 && (
          <span className="saved-count-stamp">{savedCount} saved</span>
        )}
        <span className="ep-stamp">
          EP {item.episode}
          {item.audio === "dub" ? " · DUB" : ""}
        </span>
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

const SearchPosterCardInner: React.FC<SearchPosterCardProps> = ({
  item,
  savedCount,
  onSelect,
}) => {
  return (
    <button
      type="button"
      className="firn-anime-card"
      data-crack-surface="plaque"
      data-refract-lens="card"
      data-refract-only="glass"
      onClick={() => onSelect(item.session)}
    >
      <div className="card-media poster-aspect">
        <SafeImage
          src={item.poster}
          alt=""
          fallback={<div className="card-fallback-art">{item.title}</div>}
        />
        {savedCount > 0 && (
          <span className="saved-count-stamp">{savedCount} saved</span>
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
          <span>
            {[item.type, item.season && item.year ? `${item.season} ${item.year}` : item.year]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <span>{item.status === "Currently Airing" ? "Airing" : ""}</span>
        </div>
      </div>
    </button>
  );
};

export const ReleaseCard = React.memo(ReleaseCardInner);
export const SearchPosterCard = React.memo(SearchPosterCardInner);
