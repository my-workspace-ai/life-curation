import ExpoModulesCore
import MapKit

/// 두 좌표 사이의 Apple 도보 경로(MKDirections). 위치 권한과 현재 위치를 쓰지 않는다.
public class WalkingRouteModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WalkingRoute")

    AsyncFunction("walkingRoute") { (fromLat: Double, fromLng: Double, toLat: Double, toLng: Double, promise: Promise) in
      let from = CLLocationCoordinate2D(latitude: fromLat, longitude: fromLng)
      let to = CLLocationCoordinate2D(latitude: toLat, longitude: toLng)
      guard CLLocationCoordinate2DIsValid(from), CLLocationCoordinate2DIsValid(to) else {
        promise.reject("ERR_COORDINATE", "invalid coordinate")
        return
      }
      let request = MKDirections.Request()
      request.source = MKMapItem(placemark: MKPlacemark(coordinate: from))
      request.destination = MKMapItem(placemark: MKPlacemark(coordinate: to))
      request.transportType = .walking
      request.requestsAlternateRoutes = false

      MKDirections(request: request).calculate { response, error in
        guard let route = response?.routes.first else {
          let mkError = error as? MKError
          let code = mkError?.code == .loadingThrottled ? "ERR_THROTTLED" : "ERR_NO_ROUTE"
          promise.reject(code, error?.localizedDescription ?? "no route")
          return
        }
        let count = route.polyline.pointCount
        var points = [CLLocationCoordinate2D](repeating: kCLLocationCoordinate2DInvalid, count: count)
        route.polyline.getCoordinates(&points, range: NSRange(location: 0, length: count))
        promise.resolve([
          "distanceM": route.distance,
          "seconds": route.expectedTravelTime,
          "coordinates": points.map { ["latitude": $0.latitude, "longitude": $0.longitude] }
        ] as [String: Any])
      }
    }
    .runOnQueue(.main)
  }
}
