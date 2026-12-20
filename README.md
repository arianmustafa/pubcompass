<p align="center">
  <img src="icons/icon-512.png" alt="Pub Compass icon" width="128" />
</p>

# Pub Compass

A mobile web compass that points to the nearest pub, bar, or beer garden.

Live: https://arianmustafa.github.io/pubcompass/

## Usage

Open the link above on your phone and tap **Start Compass**. On iOS or Android you can add it to your home screen to run it full-screen.

Live GPS and compass sensors require HTTPS. On desktop or over plain HTTP, use **Demo Mode** to test the compass with a manual heading slider.

## Local development

No build step or dependencies are needed:

```bash
npm run dev      # serves on http://localhost:8080
npm test         # runs unit tests (Node 20+)
```

## Notes

- **Data:** Queries [OpenStreetMap](https://www.openstreetmap.org/) data via [Photon](https://photon.komoot.io/) with automatic fallback to public Overpass mirrors (`amenity=pub|bar|biergarten`, excluding nightclubs). Searches 2 km first, widening to 5 km and 15 km if empty, with a 30-minute `localStorage` cache (invalidated after moving 500 m).
- **Sensors:** Uses `webkitCompassHeading` on iOS (requested on button tap) and `deviceorientationabsolute` on Android, falling back to GPS movement heading when walking if no magnetometer is available.
- **License / Attribution:** Code is [MIT](LICENSE); map data © OpenStreetMap contributors (ODbL).
