export interface Place {
  id?: number;
  placeName: string;
  address: string;
  category: string;
  recommendedMenu: string[];
  mood: string;
  thumbnailUrl: string;
}

export interface AnalyzeRequest {
  youtubeUrl: string;
}

export interface AnalyzeResponse {
  places: Place[];
}
