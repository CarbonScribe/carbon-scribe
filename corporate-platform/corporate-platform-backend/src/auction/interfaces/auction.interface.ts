export interface IAuction {
  id: string;
  creditId: string;
  quantity: number;
  remaining: number;
  startPrice: number;
  currentPrice: number;
  floorPrice: number;
  priceDecrement: number;
  decrementInterval: number; // in minutes
  startTime: Date;
  endTime: Date;
  lastPriceUpdate: Date;
  status: 'pending' | 'active' | 'ended' | 'settled' | 'cancelled';
  clearingPrice?: number;
  totalSold?: number;
  createdAt: Date;
  updatedAt: Date;
}
