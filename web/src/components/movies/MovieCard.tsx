import React from "react";
import type { MovieCatalogItem } from "../../types/movies";
import { SafeImage } from "../ui/SafeImage";

interface MoviePosterCardProps {
  item: MovieCatalogItem;
  savedCount: number;
  onSelect: (session: string) => void;
}

const MoviePosterCardInner: React.FC<MoviePosterCardProps> = ({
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

        {item.score != null && (
          <span className="ep-stamp">★ {item.score.toFixed(1)}</span>
        )}
      </div>

      <div className="card-caption">
        <span className="card-title">{item.title}</span>
        <div className="card-submeta">
          <span>
            {[
              item.isMovie ? "Movie" : "Series",
              item.year,
              item.genres.slice(0, 1).join(""),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {item.subtitles.length > 0 && (
            <span>{item.subtitles.length} subs</span>
          )}
        </div>
      </div>
    </button>
  );
};

export const MoviePosterCard = React.memo(MoviePosterCardInner);
