import ExpoModulesCore
import MapKit

/// 진행 중인 경로 요청 하나. 메인 큐에서만 다루고 promise 는 한 번만 끝낸다
private final class RouteCall {
  let directions: MKDirections
  private var promise: Promise?

  init(directions: MKDirections, promise: Promise) {
    self.directions = directions
    self.promise = promise
  }

  func resolve(_ value: [String: Any]) {
    promise?.resolve(value)
    promise = nil
  }

  func reject(_ code: String, _ message: String) {
    promise?.reject(code, message)
    promise = nil
  }
}

/// 두 좌표 사이의 Apple 도보 경로(MKDirections). 위치 권한과 현재 위치를 쓰지 않는다.
public class WalkingRouteModule: Module {
  private var calls: [Int: RouteCall] = [:]

  public func definition() -> ModuleDefinition {
    Name("WalkingRoute")

    AsyncFunction("walkingRoute") { (id: Int, fromLat: Double, fromLng: Double, toLat: Double, toLng: Double, promise: Promise) in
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

      let call = RouteCall(directions: MKDirections(request: request), promise: promise)
      self.calls[id] = call
      call.directions.calculate { [weak self] response, error in
        self?.calls[id] = nil
        guard let route = response?.routes.first else {
          let mkError = error as? MKError
          let code = mkError?.code == .loadingThrottled ? "ERR_THROTTLED" : "ERR_NO_ROUTE"
          call.reject(code, error?.localizedDescription ?? "no route")
          return
        }
        let count = route.polyline.pointCount
        var points = [CLLocationCoordinate2D](repeating: kCLLocationCoordinate2DInvalid, count: count)
        route.polyline.getCoordinates(&points, range: NSRange(location: 0, length: count))
        call.resolve([
          "distanceM": route.distance,
          "seconds": route.expectedTravelTime,
          "coordinates": points.map { ["latitude": $0.latitude, "longitude": $0.longitude] }
        ])
      }
    }
    .runOnQueue(.main)

    Function("cancel") { (id: Int) in
      DispatchQueue.main.async { [weak self] in
        guard let call = self?.calls.removeValue(forKey: id) else { return }
        call.directions.cancel()
        call.reject("ERR_CANCELLED", "cancelled")
      }
    }
  }
}
