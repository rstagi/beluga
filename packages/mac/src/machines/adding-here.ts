/**
 * Whether Add a Computer is open (BLG-1404): it lists devices nearby itself, so the unasked
 * Add “name”? card (NearbyOffer) stays away while it shows, and one device isn't offered twice.
 */
let open = 0;

export const addingHere = {
  /** Add a Computer opened; call what it returns when it closes. */
  enter(): () => void {
    open += 1;
    let left = false;
    return () => {
      if (left) return;
      left = true;
      open -= 1;
    };
  },
  active: (): boolean => open > 0,
};
